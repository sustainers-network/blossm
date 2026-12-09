// The owner's dead-letter tool of tools/dead_letters.mjs, with nothing real
// behind it: the gcloud commands it would run are answered here. No test
// runs gcloud or sends a request.
//
// What gcloud answers is made up from Google's documentation of it: that a
// pull lists `ackId` and `message` with `data` in base64, the attribute a
// dead letter names its subscription in, and the command that gives a
// message back, are not shown here to be what the cloud does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { read, sourcesOf, work } from "../dead_letters.mjs";
import { plan } from "../deploy_all.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../dead_letters.mjs", import.meta.url));
const PROJECT = "blossm-network-development";
const sources = sourcesOf(plan(REPO, "development").procedures);

const KEY = "create-command-3985184894-create.key.system";
const SCENE = "register-command-2541972388-register.scene.core";
const VIEW = "scenes-projection-2772024607-register.scene.core";
// Marked texts that must never be shown: what a notice or gcloud could hold.
const SECRET = "SECRET-PAYLOAD-VALUE";
const ADDRESS = "someone@example.com";

// A notice as an event store publishes it, and the dead letter Pub/Sub
// makes of it. `more` is put in the notice beside what names it.
const noticeOf = (hash, topic, more = {}) => {
  const [action, domain, service] = topic.split(".");
  return JSON.stringify({ hash, root: "some-root", action, domain, service, network: "development.blossm.network", saved: "2026-12-09T10:00:00.000Z", ...more });
};
const letterOf = (ackId, source, data, attributes = {}) => ({
  ackId,
  message: {
    data: Buffer.from(data).toString("base64"),
    messageId: "1234567890",
    publishTime: "2026-12-09T12:00:00.000Z",
    attributes: {
      CloudPubSubDeadLetterSourceSubscription: source,
      CloudPubSubDeadLetterSourceDeliveryCount: "20",
      ...attributes,
    },
  },
  deliveryAttempt: 1,
});
const key = letterOf("ack-key", KEY, noticeOf("hash-key", "create.key.system"));
const scene = letterOf("ack-scene", SCENE, noticeOf("hash-scene", "register.scene.core"));

// The subscription and what was done to it. `bend` may answer a command
// itself, or throw as a failed one does.
const stage = (letters, bend = () => {}) => {
  const seen = { commands: [], lines: [] };
  const run = async (command, args) => {
    seen.commands.push([command, ...args]);
    const given = await bend(args, seen);
    if (given !== undefined) return given;
    if (args[2] == "pull") {
      const limit = Number(args.find((arg) => arg.startsWith("--limit=")).slice(8));
      return JSON.stringify(letters.slice(0, limit));
    }
    if (args[2] == "publish") return "messageIds:\n- '99'\n";
    return "";
  };
  const did = (...args) =>
    work({ args, sources, project: PROJECT, run, print: (line) => seen.lines.push(line) });
  // What was run, with each command as one line.
  const ran = () => seen.commands.map((command) => command.join(" "));
  return { seen, did, ran };
};
const failing = (verb, stderr = `ERROR: ${SECRET} ${ADDRESS}`, code = 1) => (args) => {
  if (args[2] == verb) throw Object.assign(new Error(`Command failed ${SECRET}`), { code, stderr });
};
const PULL = `gcloud pubsub subscriptions pull event-dead-letters --project=${PROJECT} --limit=50 --format=json`;
const back = (...ids) =>
  `gcloud pubsub subscriptions modify-message-ack-deadline event-dead-letters --project=${PROJECT} --ack-deadline=0 --ack-ids=${ids.join(",")}`;
const ack = (id) => `gcloud pubsub subscriptions ack event-dead-letters --project=${PROJECT} --ack-ids=${id}`;
const refused = async (promise, pattern) => {
  let message;
  await assert.rejects(promise, (error) => {
    message = error.message;
    return pattern.test(message);
  }, `${pattern}`);
  for (const leaked of [SECRET, "@", "ERROR", "Command failed"])
    assert.ok(!message.includes(leaked), `${leaked} in: ${message}`);
  return message;
};

test("the subscriptions a dead letter may come from are the ones the deployments make", () => {
  assert.equal(sources.size, 11);
  assert.equal(sources.get(KEY), "create.key.system");
  assert.equal(sources.get(VIEW), "register.scene.core");
  // Never the dead letters' own subscription.
  assert.ok(!sources.has("event-dead-letters"));
});

test("list prints each notice's hash, topic and subscription, gives every dead letter back and takes none off", async () => {
  const { did, ran, seen } = stage([
    key,
    letterOf("ack-view", VIEW, noticeOf("hash-view", "register.scene.core", { payload: SECRET, email: ADDRESS })),
  ]);
  assert.equal(await did("list"), 0);
  assert.deepEqual(seen.lines, [
    `hash-key  create.key.system  from ${KEY}`,
    `hash-view  register.scene.core  from ${VIEW}`,
    "2 dead letters.",
  ]);
  assert.deepEqual(ran(), [PULL, back("ack-key", "ack-view")]);

  // None there: nothing to give back.
  const none = stage([]);
  assert.equal(await none.did("list"), 0);
  assert.deepEqual(none.seen.lines, ["0 dead letters."]);
  assert.deepEqual(none.ran(), [PULL]);

  // As many as one run pulls: there may be more.
  const many = stage(Array.from({ length: 60 }, (_, at) => letterOf(`ack-${at}`, KEY, noticeOf(`hash-${at}`, "create.key.system"))));
  await many.did("list");
  assert.equal(many.seen.lines.at(-1), "50 dead letters, and there may be more: 50 is the most one run pulls.");
  assert.equal(many.seen.commands[1].at(-1).split(",").length, 50);
});

test("list says of a dead letter that is not one of Dia's notices only why, and gives it back too", async () => {
  const good = noticeOf("hash-x", "create.key.system");
  const { did, ran, seen } = stage([
    // From a subscription that is not Dia's.
    letterOf("a1", "someone-elses-subscription", good),
    // No subscription named, and one that is no name.
    { ackId: "a2", message: { data: Buffer.from(good).toString("base64") } },
    letterOf("a3", `${SECRET} ${ADDRESS}`, good),
    // A notice of a topic its subscription is not on.
    letterOf("a4", SCENE, good),
    // Not a notice: not JSON, not base64, no hash, a hash that is no name,
    // an action that could not name a topic, not text.
    letterOf("a5", KEY, `${SECRET} ${ADDRESS}`),
    { ...key, ackId: "a6", message: { ...key.message, data: `${SECRET}!` } },
    letterOf("a7", KEY, JSON.stringify({ action: "create", domain: "key", service: "system", secret: SECRET })),
    letterOf("a8", KEY, noticeOf(`${SECRET} ${ADDRESS}`, "create.key.system")),
    letterOf("a9", KEY, noticeOf("hash-y", `../${SECRET}.key.system`)),
    letterOf("a10", KEY, Buffer.from([0xff, 0xfe, 0x7b])),
    // A notice with a byte outside what gcloud can be given.
    letterOf("a11", KEY, noticeOf("hash-z", "create.key.system", { root: "résumé" })),
    letterOf("a12", KEY, noticeOf("hash-n", "create.key.system", { root: "a\nb" }).replace("\\n", "\n")),
  ]);
  assert.equal(await did("list"), 0);
  assert.deepEqual(seen.lines, [
    "not one to send again: it came from someone-elses-subscription, which is not a subscription of Dia's (hash-x)",
    "not one to send again: it does not say which subscription it came from (hash-x)",
    "not one to send again: it does not say which subscription it came from (hash-x)",
    `not one to send again: it is a notice of create.key.system, and ${SCENE} is not on that topic (hash-x)`,
    ...Array(6).fill("not one to send again: its data is not an event's notice"),
    "not one to send again: its notice holds bytes gcloud cannot be given as they are (hash-z)",
    "not one to send again: its data is not an event's notice",
    "12 dead letters.",
  ]);
  assert.deepEqual(ran(), [PULL, back(...Array.from({ length: 12 }, (_, at) => `a${at + 1}`))]);
  assert.ok(!JSON.stringify(seen.lines).includes(SECRET) && !JSON.stringify(seen.lines).includes("@"));
});

test("check pulls one dead letter, gives it back at once, and exits 1 when there is one", async () => {
  const one = `gcloud pubsub subscriptions pull event-dead-letters --project=${PROJECT} --limit=1 --format=json`;
  const some = stage([key, scene]);
  assert.equal(await some.did("check"), 1);
  assert.deepEqual(some.ran(), [one, back("ack-key")]);
  assert.deepEqual(some.seen.lines, ["There are dead letters. See them with: yarn -s dead-letters list"]);
  // Whatever it is: one that is no notice is still a dead letter.
  const odd = stage([letterOf("ack-odd", "another", SECRET)]);
  assert.equal(await odd.did("check"), 1);
  assert.deepEqual(odd.ran(), [one, back("ack-odd")]);

  const none = stage([]);
  assert.equal(await none.did("check"), 0);
  assert.deepEqual(none.ran(), [one]);
  assert.deepEqual(none.seen.lines, ["No dead letter was given."]);

  // A check that could not be made is not a check that found nothing.
  await refused(stage([key], failing("pull")).did("check"), /^gcloud could not pull the dead letters: /);
  await refused(stage([key], () => "Listed 0 items.").did("check"), /^gcloud pulled something that is not a list of dead letters$/);
  await refused(stage([key], () => "{}").did("check"), /not a list of dead letters$/);
});

test("redrive publishes the notice's own bytes to its topic, and takes the dead letter off only after that", async () => {
  // Bytes as an event store would not lay them out again: spaces, an order
  // of its own, escapes, and every printable character.
  const printable = Array.from({ length: 95 }, (_, at) => String.fromCharCode(32 + at)).join("");
  const raw = `{ "service":"system",  "hash" : "hash-key", "domain":"key","action":"create", "x":${JSON.stringify(printable)}, "n":1.50, "u":"\\u00e9" }`;
  const data = Buffer.from(raw);
  const { did, ran, seen } = stage([scene, letterOf("ack-key", KEY, data), letterOf("ack-other", VIEW, noticeOf("hash-view", "register.scene.core"))]);
  assert.equal(await did("redrive", "hash-key"), 0);

  // The others are given back before anything is published, then the
  // publish, then the ack, and nothing else.
  assert.deepEqual(ran().map((line) => line.replace(/--message=.*/s, "--message=...")), [
    PULL,
    back("ack-scene", "ack-other"),
    `gcloud pubsub topics publish create.key.system --project=${PROJECT} --message=...`,
    ack("ack-key"),
  ]);
  // Byte for byte what was pulled.
  const publish = seen.commands[2];
  assert.deepEqual(publish.slice(0, 6), ["gcloud", "pubsub", "topics", "publish", "create.key.system", `--project=${PROJECT}`]);
  assert.equal(publish.length, 7);
  assert.ok(publish[6].startsWith("--message="));
  assert.ok(Buffer.from(publish[6].slice("--message=".length), "utf8").equals(data));
  assert.equal(publish[6].slice("--message=".length), raw);
  assert.deepEqual(seen.lines, ["Sent hash-key again to create.key.system and took its dead letter off."]);
});

test("the ack waits for the publish to have ended well", async () => {
  // The publish takes a while: nothing is run until it has answered.
  let published = false;
  const order = [];
  const { did } = stage([key], async (args) => {
    if (args[2] == "publish") {
      await new Promise((resolve) => setTimeout(resolve, 20));
      published = true;
      order.push("published");
    }
    if (args[2] == "ack") order.push(published ? "ack after" : "ack before");
  });
  assert.equal(await did("redrive", "hash-key"), 0);
  assert.deepEqual(order, ["published", "ack after"]);
});

test("a publish that fails leaves the dead letter there: no ack, and it is given back", async () => {
  for (const [bend, pattern] of [
    [failing("publish"), /^gcloud could not publish the notice, and its dead letter is kept: it failed for another reason: run `gcloud pubsub topics publish create\.key\.system --project=blossm-network-development --message='<the notice>'` to see why$/],
    [failing("publish", `status: PERMISSION_DENIED for ${ADDRESS}`), /dead letter is kept: permission denied: the account signed in needs roles\/pubsub\.subscriber and roles\/pubsub\.publisher on blossm-network-development$/],
    [failing("publish", "Reauthentication required."), /dead letter is kept: the login has expired or is missing: run `gcloud auth login`$/],
    [failing("publish", "", "ENOENT"), /dead letter is kept: gcloud is not installed, or is not on the PATH$/],
  ]) {
    const { did, ran } = stage([key, scene], bend);
    await refused(did("redrive", "hash-key"), pattern);
    const lines = ran();
    assert.equal(lines.length, 4);
    assert.equal(lines[1], back("ack-scene"));
    assert.ok(lines[2].startsWith("gcloud pubsub topics publish create.key.system "));
    assert.equal(lines[3], back("ack-key"));
    assert.ok(!lines.some((line) => / ack /.test(line)));
  }
});

test("a dead letter that cannot be sent again is never published or taken off", async () => {
  const good = noticeOf("hash-key", "create.key.system");
  for (const [letter, pattern] of [
    [letterOf("ack-key", "someone-elses-subscription", good), /^that dead letter is not one to send again: it came from someone-elses-subscription, which is not a subscription of Dia's$/],
    [{ ackId: "ack-key", message: { data: Buffer.from(good).toString("base64") } }, /it does not say which subscription it came from$/],
    [letterOf("ack-key", SCENE, good), /it is a notice of create\.key\.system, and register-command-2541972388-register\.scene\.core is not on that topic$/],
    [letterOf("ack-key", KEY, noticeOf("hash-key", "create.key.system", { root: "é" })), /its notice holds bytes gcloud cannot be given as they are$/],
  ]) {
    const { did, ran } = stage([letter, scene]);
    await refused(did("redrive", "hash-key"), pattern);
    assert.deepEqual(ran(), [PULL, back("ack-scene"), back("ack-key")]);
  }
  // Data that is no notice names no event, so no hash finds it.
  const odd = stage([letterOf("ack-odd", KEY, `{"hash":"hash-key" ${SECRET}`), scene]);
  await refused(odd.did("redrive", "hash-key"), /^no dead letter of that event among the 2 pulled$/);
  assert.deepEqual(odd.ran(), [PULL, back("ack-odd", "ack-scene")]);

  // Not there at all, with a batch that was full.
  const many = stage(Array.from({ length: 50 }, (_, at) => letterOf(`ack-${at}`, KEY, noticeOf(`hash-${at}`, "create.key.system"))));
  await refused(many.did("redrive", "hash-key"), /^no dead letter of that event among the 50 pulled, and there may be more: run it again$/);
  assert.equal(many.ran().length, 2);
  // None pulled.
  const none = stage([]);
  await refused(none.did("redrive", "hash-key"), /^no dead letter of that event among the 0 pulled$/);
  assert.deepEqual(none.ran(), [PULL]);

  // An ack id that could not be given to gcloud: not sent, since it could
  // not be taken off.
  const noId = stage([{ ...key, ackId: "a,b" }]);
  await refused(noId.did("redrive", "hash-key"), /^that dead letter was pulled with no ack id to take it off by$/);
  assert.deepEqual(noId.ran(), [PULL]);
  const listed = stage([{ ...key, ackId: undefined }, scene]);
  await refused(listed.did("list"), /^a dead letter was pulled with no ack id that can be given back: it comes back by itself within 10 minutes$/);
  assert.deepEqual(listed.ran(), [PULL, back("ack-scene")]);
});

test("the same event's notice from two subscriptions is sent again for each, one after the other", async () => {
  const data = noticeOf("hash-scene", "register.scene.core");
  const { did, ran } = stage([letterOf("ack-view", VIEW, data), key, scene]);
  assert.equal(await did("redrive", "hash-scene"), 0);
  const publish = `gcloud pubsub topics publish register.scene.core --project=${PROJECT} --message=${data}`;
  assert.deepEqual(ran(), [PULL, back("ack-key"), publish, ack("ack-view"), publish, ack("ack-scene")]);

  // The second publish fails: the first stays taken off, the second is given back.
  let publishes = 0;
  const second = stage([letterOf("ack-view", VIEW, data), scene], (args) => {
    if (args[2] == "publish" && ++publishes == 2) throw Object.assign(new Error("failed"), { code: 1, stderr: SECRET });
  });
  await refused(second.did("redrive", "hash-scene"), /^gcloud could not publish the notice/);
  assert.deepEqual(second.ran(), [PULL, publish, ack("ack-view"), publish, back("ack-scene")]);
});

test("an ack or a giving back that fails is said, with nothing of what gcloud printed", async () => {
  const acked = stage([key], failing("ack"));
  await refused(
    acked.did("redrive", "hash-key"),
    /^the notice was published again, but gcloud could not take its dead letter off, which is safe to send again: it failed for another reason: run `gcloud pubsub subscriptions ack event-dead-letters --project=blossm-network-development --ack-ids=<the ack id>` to see why$/
  );
  const back = await refused(
    stage([key], failing("modify-message-ack-deadline")).did("list"),
    /^gcloud could not give the dead letters back, and they come back by themselves within 10 minutes: it failed for another reason: run `gcloud pubsub subscriptions modify-message-ack-deadline event-dead-letters --project=blossm-network-development --ack-deadline=0 --ack-ids=<the ack ids>` to see why$/
  );
  assert.ok(!back.includes("ack-key"));
  await refused(
    stage([key], failing("pull", "PERMISSION_DENIED")).did("list"),
    /^gcloud could not pull the dead letters: permission denied: the account signed in needs roles\/pubsub\.subscriber and roles\/pubsub\.publisher on blossm-network-development$/
  );
});

test("only list, check and redrive with a hash are commands: nothing takes a dead letter off without sending it", async () => {
  for (const args of [[], ["ack"], ["ack", "hash-key"], ["delete", "hash-key"], ["purge"], ["list", "--project=another"], ["check", "x"], ["redrive"], ["redrive", "hash-key", "--force"], ["--project", "another", "list"]]) {
    const { did, ran } = stage([key]);
    await refused(did(...args), /^Usage: dead-letters list \| check \| redrive <an event's hash>$/);
    assert.deepEqual(ran(), []);
  }
  const { did, ran } = stage([key]);
  await refused(did("redrive", `--message=${SECRET}`), /^that is not an event's hash$/);
  await refused(did("redrive", "a b"), /^that is not an event's hash$/);
  assert.deepEqual(ran(), []);
  // The only ack there is follows a publish, in every run above and here.
  const source = fs.readFileSync(script, "utf8");
  assert.equal(source.match(/"ack"/g).length, 1);
  assert.ok(!/auto-ack|seek|purge/.test(source));
});

test("a dead letter is read without being changed, and what it holds beside its names is dropped", () => {
  const data = noticeOf("hash-key", "create.key.system", { payload: SECRET });
  const letter = read(letterOf("ack-key", KEY, data, { more: ADDRESS }), sources);
  assert.deepEqual(Object.keys(letter).sort(), ["ackId", "data", "hash", "source", "topic"]);
  assert.ok(letter.data.equals(Buffer.from(data)));
  assert.deepEqual(
    [letter.ackId, letter.hash, letter.source, letter.topic],
    ["ack-key", "hash-key", KEY, "create.key.system"]
  );
  for (const entry of [null, undefined, 7, "x", [], {}, { message: null }, { ackId: 5, message: { data: 5, attributes: [] } }])
    assert.deepEqual(read(entry, sources), { ackId: undefined, problem: "its data is not an event's notice" });
  // A name of the map's own is not a subscription.
  assert.match(read(letterOf("a", "constructor", data), sources).problem, /which is not a subscription of Dia's$/);
});

// From here on the command itself, in a process of its own whose PATH holds
// a `gcloud` made here, which notes what it was run with. The real gcloud
// cannot be found.
const sandbox = (body) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dead-letters-cli-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const ran = path.join(dir, "gcloud-ran");
  fs.writeFileSync(path.join(bin, "gcloud"), `#!/bin/sh\necho "$@" >> "${ran}"\n${body}\n`, { mode: 0o755 });
  const node = (...args) =>
    spawnSync(process.execPath, args, { encoding: "utf8", env: { PATH: bin, HOME: dir } });
  return { ran, node, cli: (...args) => node(script, ...args), unmake: () => fs.rmSync(path.join(bin, "gcloud")) };
};

test("loading the module runs no command", () => {
  const { ran, node } = sandbox("echo '[]'");
  // Loaded from a file of its own, as a test or another tool loads it.
  const loader = path.join(path.dirname(ran), "load.mjs");
  fs.writeFileSync(
    loader,
    `const loaded = await import(${JSON.stringify(script)});
     console.log(Object.keys(loaded).sort().join());`
  );
  const { status, stdout, stderr } = node(loader);
  assert.equal(stderr, "");
  assert.deepEqual([status, stdout], [0, "read,sourcesOf,work\n"]);
  assert.ok(!fs.existsSync(ran));
});

test("the command exits 0, 1 or 2, runs gcloud against the configured project, and prints nothing gcloud did", () => {
  const empty = sandbox("echo '[]'");
  const checked = empty.cli("check");
  assert.deepEqual([checked.status, checked.stdout, checked.stderr], [0, "No dead letter was given.\n", ""]);
  assert.equal(
    fs.readFileSync(empty.ran, "utf8"),
    "pubsub subscriptions pull event-dead-letters --project=blossm-network-development --limit=1 --format=json\n"
  );
  const usage = empty.cli("ack", "hash-key");
  assert.deepEqual([usage.status, usage.stdout, usage.stderr], [2, "", "Usage: dead-letters list | check | redrive <an event's hash>\n"]);

  // One dead letter: the check exits 1 and gives it back.
  const pulled = JSON.stringify([key]).replace(/'/g, "");
  const some = sandbox(`case "$3" in pull) echo '${pulled}';; esac`);
  const found = some.cli("check");
  assert.deepEqual([found.status, found.stderr], [1, ""]);
  assert.equal(found.stdout, "There are dead letters. See them with: yarn -s dead-letters list\n");
  assert.match(fs.readFileSync(some.ran, "utf8"), /\npubsub subscriptions modify-message-ack-deadline event-dead-letters --project=blossm-network-development --ack-deadline=0 --ack-ids=ack-key\n$/);

  // A gcloud that is refused, and none at all.
  const denied = sandbox(`echo "ERROR: User [${ADDRESS}] ${SECRET} status: PERMISSION_DENIED" >&2\nexit 1`);
  const refusedRun = denied.cli("list");
  assert.deepEqual(
    [refusedRun.status, refusedRun.stdout, refusedRun.stderr],
    [2, "", "gcloud could not pull the dead letters: permission denied: the account signed in needs roles/pubsub.subscriber and roles/pubsub.publisher on blossm-network-development\n"]
  );
  denied.unmake();
  const none = denied.cli("check");
  assert.deepEqual([none.status, none.stdout, none.stderr], [2, "", "gcloud could not pull the dead letters: gcloud is not installed, or is not on the PATH\n"]);
});
