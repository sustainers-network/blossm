// The owner's tool for the project's dead letters: the notices that a
// command or a projection could not finish and that Pub/Sub moved to the
// `event-dead-letters` subscription.
//
// Usage: node tools/dead_letters.mjs list
//        node tools/dead_letters.mjs check
//        node tools/dead_letters.mjs redrive <an event's hash>
//
// For the owner to run, and nobody else: it runs gcloud as whoever is signed
// in. The project comes from config.yaml and no flag names another.
//
// `list` prints what is there. `check` says whether anything is there, and
// exits 1 when something is. `redrive` publishes one event's notice again to
// the topic it first went to, with the same bytes, and takes it off the dead
// letters only once gcloud has said the publish succeeded. Nothing here
// takes a dead letter off without sending it again. Every dead letter that
// is pulled and not sent again is given back at once.
//
// Only a notice's hash, its topic and its subscription are printed, and each
// only once it has been checked to be no more than a name. See
// docs/DEVELOPMENT_SETUP.md, "Dead letters".
import { fileURLToPath } from "node:url";

import { deadLetters as DEAD_LETTERS } from "@blossm/merge-cli-template/src/event_rules.js";

import { plan, subscriptions } from "./deploy_all.mjs";
import { Refusal, placeOf, refuse, run, whyFailed } from "./gcloud.mjs";

// The most dead letters one run pulls.
const BATCH = 50;
const ROLES = "roles/pubsub.subscriber and roles/pubsub.publisher";
// Where Pub/Sub writes the subscription a dead letter was moved from.
const SOURCE = "CloudPubSubDeadLetterSourceSubscription";

const HASH = /^[\w-]{1,128}$/;
const NAME = /^[a-z0-9-]{1,100}$/;
const SUBSCRIPTION = /^[\w.-]{1,255}$/;
// An ack id is given to gcloud in a list split at commas.
const ACK = /^[^\s,]{1,2048}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const isObject = (value) =>
  value !== null && typeof value == "object" && !Array.isArray(value);

// Dia's own subscriptions, each with the topic it is on, as the deployments
// make them.
export const sourcesOf = (procedures) =>
  new Map(subscriptions(procedures).map(({ name, topic }) => [name, topic]));

// One pulled dead letter, read as far as it can be. `problem` says why it
// cannot be sent again, and is of fixed words and checked names only.
// `data` is the notice's bytes as they were published.
export const read = (entry, sources) => {
  const letter = {
    ackId: typeof entry?.ackId == "string" && ACK.test(entry.ackId) ? entry.ackId : undefined,
  };
  const message = isObject(entry?.message) ? entry.message : {};
  const source = isObject(message.attributes) ? message.attributes[SOURCE] : undefined;
  if (typeof source == "string" && SUBSCRIPTION.test(source)) letter.source = source;

  const bytes =
    typeof message.data == "string" && message.data && BASE64.test(message.data)
      ? Buffer.from(message.data, "base64")
      : undefined;
  let notice;
  try {
    notice = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // Not a notice: said below.
  }
  const named =
    isObject(notice) &&
    typeof notice.hash == "string" &&
    HASH.test(notice.hash) &&
    ["action", "domain", "service"].every(
      (key) => typeof notice[key] == "string" && NAME.test(notice[key])
    );
  if (named) {
    letter.hash = notice.hash;
    letter.topic = `${notice.action}.${notice.domain}.${notice.service}`;
  }

  if (!named) letter.problem = "its data is not an event's notice";
  else if (!letter.source) letter.problem = "it does not say which subscription it came from";
  else if (!sources.has(letter.source))
    letter.problem = `it came from ${letter.source}, which is not a subscription of Dia's`;
  else if (sources.get(letter.source) != letter.topic)
    letter.problem = `it is a notice of ${letter.topic}, and ${letter.source} is not on that topic`;
  // ponytail: a notice goes to gcloud as an argument, which is certain to
  // carry these bytes as they are and no others. Every notice the event
  // stores publish is of these. One that is not would take a publish over
  // HTTP, with the bytes in the request's body.
  else if (!bytes.every((byte) => byte >= 0x20 && byte <= 0x7e))
    letter.problem = "its notice holds bytes gcloud cannot be given as they are";
  else letter.data = bytes;
  return letter;
};

// Does the work of one command line and answers what to exit with: 0, or 1
// for a `check` that found dead letters. Throws a refusal for anything that
// did not go as it should. `sources` is `sourcesOf`'s, `run` runs a command
// and answers what it printed, or throws with the `code` it failed by and
// the `stderr` it printed, and `print` is given each line to show.
export const work = async ({ args, sources, project, run, print }) => {
  const [command, hash] = args;
  const usage = "Usage: dead-letters list | check | redrive <an event's hash>";
  if (!["list", "check", "redrive"].includes(command)) refuse(usage);
  if (args.length != (command == "redrive" ? 2 : 1)) refuse(usage);
  if (command == "redrive" && !HASH.test(hash)) refuse("that is not an event's hash");

  // `shown` is the command for the owner to run by hand, with no ack id and
  // no notice in it.
  const gcloud = async (what, group, verb, name, flags, shown) => {
    try {
      return await run("gcloud", ["pubsub", group, verb, name, `--project=${project}`, ...flags]);
    } catch (error) {
      refuse(
        `${what}: ${whyFailed(error, `gcloud pubsub ${group} ${verb} ${name} --project=${project} ${shown}`, ROLES)}`
      );
    }
  };
  const subscription = (what, verb, flags, shown) =>
    gcloud(what, "subscriptions", verb, DEAD_LETTERS, flags, shown);

  // Given back: asked for again at once, by anyone who pulls.
  const giveBack = async (letters) => {
    const ids = letters.flatMap(({ ackId }) => (ackId ? [ackId] : []));
    if (ids.length)
      await subscription(
        "gcloud could not give the dead letters back, and they come back by themselves within 10 minutes",
        "modify-message-ack-deadline",
        ["--ack-deadline=0", `--ack-ids=${ids.join(",")}`],
        "--ack-deadline=0 --ack-ids=<the ack ids>"
      );
  };

  const limit = command == "check" ? 1 : BATCH;
  let pulled;
  try {
    pulled = JSON.parse(
      await subscription(
        "gcloud could not pull the dead letters",
        "pull",
        [`--limit=${limit}`, "--format=json"],
        `--limit=${limit} --format=json`
      )
    );
  } catch (error) {
    if (error instanceof Refusal) throw error;
  }
  if (!Array.isArray(pulled)) refuse("gcloud pulled something that is not a list of dead letters");
  const letters = pulled.map((entry) => read(entry, sources));
  // What is still held here, to give back whatever happens next.
  let held = letters;
  let exit = 0;
  try {
    if (command == "check") {
      await giveBack(held);
      held = [];
      if (letters.length) {
        print("There are dead letters. See them with: yarn -s dead-letters list");
        exit = 1;
      } else print("No dead letter was given.");
    } else if (command == "list") {
      await giveBack(held);
      held = [];
      for (const { hash: noticed, topic, source, problem } of letters)
        print(
          problem
            ? `not one to send again: ${problem}${noticed ? ` (${noticed})` : ""}`
            : `${noticed}  ${topic}  from ${source}`
        );
      print(
        `${letters.length} dead letter${letters.length == 1 ? "" : "s"}${letters.length == limit ? `, and there may be more: ${limit} is the most one run pulls` : ""}.`
      );
    } else {
      const chosen = letters.filter((letter) => letter.hash == hash);
      // The others first, so that none waits on the publish.
      await giveBack(letters.filter((letter) => !chosen.includes(letter)));
      held = chosen;
      if (!chosen.length)
        refuse(
          `no dead letter of that event among the ${letters.length} pulled${letters.length == limit ? ", and there may be more: run it again" : ""}`
        );
      const wrong = chosen.find(({ problem }) => problem);
      if (wrong) refuse(`that dead letter is not one to send again: ${wrong.problem}`);
      // One that could not be taken off afterwards is not sent at all.
      if (chosen.some(({ ackId }) => !ackId))
        refuse("that dead letter was pulled with no ack id to take it off by");
      for (const letter of chosen) {
        // The notice again, byte for byte, to the topic it first went to.
        await gcloud(
          "gcloud could not publish the notice, and its dead letter is kept",
          "topics",
          "publish",
          letter.topic,
          [`--message=${letter.data.toString("latin1")}`],
          "--message='<the notice>'"
        );
        // Only now, with the publish done, is the dead letter taken off.
        await subscription(
          "the notice was published again, but gcloud could not take its dead letter off, which is safe to send again",
          "ack",
          [`--ack-ids=${letter.ackId}`],
          "--ack-ids=<the ack id>"
        );
        held = held.filter((other) => other != letter);
        print(`Sent ${letter.hash} again to ${letter.topic} and took its dead letter off.`);
      }
    }
  } catch (error) {
    // What is still held is given back. Whatever went wrong first is what
    // is said.
    await giveBack(held).catch(() => {});
    throw error;
  }
  if (letters.some(({ ackId }) => !ackId))
    refuse(
      "a dead letter was pulled with no ack id that can be given back: it comes back by itself within 10 minutes"
    );
  return exit;
};

const main = async () => {
  const { app, procedures } = plan(fileURLToPath(new URL("..", import.meta.url)));
  process.exitCode = await work({
    args: process.argv.slice(2),
    sources: sourcesOf(procedures),
    project: placeOf(app).project,
    run,
    print: (line) => console.log(line),
  });
};

if (process.argv[1] == fileURLToPath(import.meta.url))
  main().catch((error) => {
    // Only what was written here is printed: never a command's own output.
    console.error(error instanceof Refusal ? error.message : "The dead letters could not be worked on");
    process.exitCode = 2;
  });
