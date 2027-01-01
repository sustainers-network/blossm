// The owner's tool for the project's dead letters: the notices that a
// command or a projection could not finish and that Pub/Sub moved to the
// `event-dead-letters` subscription.
//
// Usage: node tools/dead_letters.mjs list
//        node tools/dead_letters.mjs check
//        node tools/dead_letters.mjs redrive <an event's hash>
//        node tools/dead_letters.mjs replayed <a projection's subscription>
//
// For the owner to run, and nobody else: it runs gcloud as whoever is signed
// in. The project comes from config.yaml and no flag names another.
//
// `list` prints what is there. `check` says whether anything is there, and
// exits 1 when something is. Every dead letter that is pulled and not closed
// is given back at once. A dead letter is closed in one of two ways, by
// where it came from, and in no other:
//
// - A command's, by `redrive`: its notice is published again to the topic
//   it first went to, with the same bytes, and the dead letter is taken off
//   only once gcloud has said the publish succeeded.
// - A projection's, by `replayed`: a notice sent again writes nothing to a
//   view, so it is never published. The owner replays the projection, and
//   this takes the dead letters off only once it has itself read that a
//   replay was answered by the revision now serving, after the last of them
//   was moved, and that the projection's queues are empty. This tool never
//   starts a replay.
//
// Only a notice's hash, its topic and its subscription are printed, and each
// only once it has been checked to be no more than a name. See
// docs/DEVELOPMENT_SETUP.md, "Dead letters".
import { fileURLToPath } from "node:url";

import { deadLetters as DEAD_LETTERS } from "@blossm/merge-cli-template/src/event_rules.js";

import { plan, replayQueues, subscriptions } from "./deploy_all.mjs";
import { Refusal, placeFor, refuse, run, whyFailed } from "./gcloud.mjs";

// The most dead letters one run pulls.
const BATCH = 50;
const ROLES = "roles/pubsub.subscriber and roles/pubsub.publisher";
// What reading a replay's traces takes beside pulling.
const REPLAY_ROLES =
  "roles/pubsub.subscriber, roles/run.viewer, roles/logging.viewer and roles/cloudtasks.viewer";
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

// Dia's own subscriptions, as the deployments make them: each with the
// topic it is on, whether a command's or a projection's, and the service it
// pushes to. A projection's comes with the queues its replay works through.
export const sourcesOf = (procedures) =>
  new Map(
    subscriptions(procedures).map(({ name, topic, procedure: { config, service, region } }) => [
      name,
      {
        topic,
        kind: config.procedure,
        service,
        region,
        queues: config.procedure == "projection" ? replayQueues(config) : [],
      },
    ])
  );

// One pulled dead letter, read as far as it can be. `problem` says why it
// cannot be closed, and is of fixed words and checked names only. `kind` is
// what it came from, a command or a projection, `moved` when Pub/Sub moved
// it to the dead letters, and `data`, for a command's, the notice's bytes
// as they were published.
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
  else if (sources.get(letter.source).topic != letter.topic)
    letter.problem = `it is a notice of ${letter.topic}, and ${letter.source} is not on that topic`;
  else if (sources.get(letter.source).kind == "projection") {
    // Never sent again, so its bytes are not kept.
    letter.kind = "projection";
    const moved = typeof message.publishTime == "string" ? Date.parse(message.publishTime) : NaN;
    if (Number.isNaN(moved)) letter.problem = "it does not say when it was moved to the dead letters";
    else letter.moved = moved;
  }
  // ponytail: a notice goes to gcloud as an argument, which is certain to
  // carry these bytes as they are and no others. Every notice the event
  // stores publish is of these. One that is not would take a publish over
  // HTTP, with the bytes in the request's body.
  else if (!bytes.every((byte) => byte >= 0x20 && byte <= 0x7e))
    letter.problem = "its notice holds bytes gcloud cannot be given as they are";
  else {
    letter.kind = "command";
    letter.data = bytes;
  }
  return letter;
};

// Does the work of one command line and answers what to exit with: 0, or 1
// for a `check` that found dead letters. Throws a refusal for anything that
// did not go as it should. `sources` is `sourcesOf`'s, `run` runs a command
// and answers what it printed, or throws with the `code` it failed by and
// the `stderr` it printed, and `print` is given each line to show.
export const work = async ({ args, sources, project, run, print }) => {
  const [command, named] = args;
  const usage =
    "Usage: dead-letters list | check | redrive <an event's hash> | replayed <a projection's subscription>";
  if (!["list", "check", "redrive", "replayed"].includes(command)) refuse(usage);
  if (args.length != (["redrive", "replayed"].includes(command) ? 2 : 1)) refuse(usage);
  if (command == "redrive" && !HASH.test(named)) refuse("that is not an event's hash");
  if (command == "replayed" && sources.get(named)?.kind != "projection")
    refuse("that is not the subscription of a projection of Dia's");

  // `shown` is the rest of the command for the owner to run by hand to see
  // why it failed. It holds no ack id and no notice, and is one that prints
  // nothing it is answered.
  const gcloud = async (what, words, flags, shown, roles = ROLES) => {
    try {
      return await run("gcloud", [...words, `--project=${project}`, ...flags]);
    } catch (error) {
      refuse(
        `${what}: ${whyFailed(error, `gcloud ${words.join(" ")} --project=${project} ${shown}`, roles)}`
      );
    }
  };
  const listed = async (what, words, flags, shown) => {
    let list;
    try {
      list = JSON.parse(await gcloud(what, words, [...flags, "--format=json"], `${shown} --format=none`, REPLAY_ROLES));
    } catch (error) {
      if (error instanceof Refusal) throw error;
    }
    return list;
  };
  const subscription = (what, verb, flags, shown) =>
    gcloud(what, ["pubsub", "subscriptions", verb, DEAD_LETTERS], flags, shown);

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

  // What shows that a projection was replayed after `moved`, read here and
  // taken from nobody's word: a replay answered by the revision that now
  // serves everything, and nothing left in the queues it works through.
  // Refuses, saying which, when one is not there.
  const replayShown = async ({ service, region, queues }, moved) => {
    const described = await listed(
      "gcloud could not describe the projection's service",
      ["run", "services", "describe", service],
      [`--region=${region}`],
      `--region=${region}`
    );
    const revision = described?.status?.latestReadyRevisionName;
    const serving = Array.isArray(described?.status?.traffic)
      ? described.status.traffic.filter(({ percent } = {}) => percent > 0)
      : [];
    if (
      typeof revision != "string" ||
      !SUBSCRIPTION.test(revision) ||
      !serving.length ||
      !serving.every(({ revisionName }) => revisionName === revision)
    )
      refuse("the projection's newest revision is not the one serving everything: roll it out, then replay");

    const after = new Date(moved).toISOString();
    const answered = await listed(
      "gcloud could not read the projection's requests",
      ["logging", "read"],
      [
        `resource.type="cloud_run_revision" AND resource.labels.service_name="${service}" AND resource.labels.revision_name="${revision}" AND log_id("run.googleapis.com/requests") AND httpRequest.requestMethod="POST" AND httpRequest.requestUrl:"/replay" AND httpRequest.status>=200 AND httpRequest.status<300 AND timestamp>"${after}"`,
        "--freshness=31d",
        "--limit=1",
      ],
      "'<the filter>' --freshness=31d --limit=1"
    );
    // What was asked for is looked at again here, field by field.
    const entry = Array.isArray(answered) ? answered[0] : undefined;
    let path;
    try {
      path = new URL(entry?.httpRequest?.requestUrl).pathname;
    } catch {
      // No request, or one with no address: said below.
    }
    const status = Number(entry?.httpRequest?.status);
    if (
      !(Date.parse(entry?.timestamp) > moved) ||
      path !== "/replay" ||
      entry.httpRequest.requestMethod !== "POST" ||
      !(status >= 200 && status < 300) ||
      entry.resource?.labels?.service_name !== service ||
      entry.resource?.labels?.revision_name !== revision
    )
      refuse(
        `no replay was answered by the revision now serving since the last of these dead letters was moved, at ${after}: run \`blossm replay\` in the projection's directory, wait for it, then run this again`
      );

    for (const queue of queues) {
      const tasks = await listed(
        `gcloud could not list the tasks of ${queue}`,
        ["tasks", "list"],
        [`--queue=${queue}`, `--location=${region}`, "--limit=1"],
        `--queue=${queue} --location=${region} --limit=1`
      );
      if (!Array.isArray(tasks)) refuse(`gcloud listed the tasks of ${queue} as something that is not a list`);
      if (tasks.length) refuse(`${queue} still has work in it: the replay is not worked off yet, run this again when it is`);
    }
  };

  const limit = command == "check" ? 1 : BATCH;
  let pulled;
  try {
    pulled = JSON.parse(
      await subscription(
        "gcloud could not pull the dead letters",
        "pull",
        [`--limit=${limit}`, "--format=json"],
        `--limit=${limit} --format=none`
      )
    );
  } catch (error) {
    if (error instanceof Refusal) throw error;
  }
  if (!Array.isArray(pulled)) refuse("gcloud pulled something that is not a list of dead letters");
  const letters = pulled.map((entry) => read(entry, sources));
  const full = letters.length == limit;
  // What is still held here, to give back whatever happens next.
  let held = letters;
  let exit = 0;
  try {
    if (command == "check") {
      await giveBack(held);
      held = [];
      if (letters.length) {
        print("There are dead letters. See them with: npm run -s dead-letters list");
        exit = 1;
      } else print("No dead letter was given.");
    } else if (command == "list") {
      await giveBack(held);
      held = [];
      for (const { hash, topic, source, problem, kind } of letters)
        print(
          problem
            ? `not one to close: ${problem}${hash ? ` (${hash})` : ""}`
            : `${hash}  ${topic}  from ${source}${kind == "projection" ? `  (a projection's: replay it, then: npm run -s dead-letters replayed ${source})` : ""}`
        );
      print(
        `${letters.length} dead letter${letters.length == 1 ? "" : "s"}${full ? `, and there may be more: ${limit} is the most one run pulls` : ""}.`
      );
    } else if (command == "redrive") {
      const chosen = letters.filter((letter) => letter.hash == named && letter.kind != "projection");
      const views = letters.filter((letter) => letter.hash == named && letter.kind == "projection");
      // The others first, so that none waits on the publish. A projection's
      // is among them: its notice is never sent again.
      await giveBack(letters.filter((letter) => !chosen.includes(letter)));
      held = chosen;
      for (const { source } of views)
        print(
          `Left the dead letter from ${source}, a projection's: replay it, then: npm run -s dead-letters replayed ${source}`
        );
      if (!chosen.length)
        refuse(
          views.length
            ? "that event's dead letters are a projection's, which are not closed by sending a notice again"
            : `no dead letter of that event among the ${letters.length} pulled${full ? ", and there may be more: run it again" : ""}`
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
          ["pubsub", "topics", "publish", letter.topic],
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
    } else {
      // Only what came from this subscription, read whole, with an ack id.
      const chosen = letters.filter(
        ({ source, kind, problem, ackId }) => source == named && kind == "projection" && !problem && ackId
      );
      await giveBack(letters.filter((letter) => !chosen.includes(letter)));
      held = chosen;
      if (!chosen.length)
        refuse(
          `no dead letter from that subscription among the ${letters.length} pulled${full ? ", and there may be more: run it again" : ""}`
        );
      await replayShown(sources.get(named), Math.max(...chosen.map(({ moved }) => moved)));
      // Only now, with the replay read to be done, are they taken off.
      await subscription(
        "the replay is done, but gcloud could not take the dead letters off: run this again",
        "ack",
        [`--ack-ids=${chosen.map(({ ackId }) => ackId).join(",")}`],
        "--ack-ids=<the ack ids>"
      );
      held = [];
      for (const { hash, topic } of chosen)
        print(`Took off the dead letter of ${hash} (${topic}): the projection was replayed after it.`);
      if (full) print(`There may be more: ${limit} is the most one run pulls. Run it again.`);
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

// Splits optional `-e <env>` / `--env <env>` from the dead-letters arguments.
export const parseEnv = (argv) => {
  let env = "development";
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "-e" || argv[i] === "--env") {
      const value = argv[++i];
      if (!value || value.startsWith("-"))
        refuse("Expected an environment name after -e/--env");
      env = value;
    } else {
      rest.push(argv[i]);
    }
  }
  return { env, rest };
};

const main = async () => {
  const { env, rest } = parseEnv(process.argv.slice(2));
  const { app, procedures } = plan(
    fileURLToPath(new URL("..", import.meta.url)),
    env,
  );
  process.exitCode = await work({
    args: rest,
    sources: sourcesOf(procedures),
    project: placeFor(app, env).project,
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
