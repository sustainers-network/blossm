// The owner's evidence exporter of tools/stress/evidence.mjs, with nothing
// real behind it: the commands it would run are answered here, and so are
// the pages of Cloud Monitoring it would read. No test runs gcloud or sends
// a request.
//
// What Cloud Monitoring answers is made up from Google's documentation of
// it, as the exporter is written from it: the names of the metrics and
// their labels, how a page ends and how a sample is timed are not shown
// here to be what the cloud does.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { attach } from "../stress/canary.mjs";
import { collect, placeOf, windowOf } from "../stress/evidence.mjs";

const configFile = fileURLToPath(new URL("../../config.yaml", import.meta.url));
const script = fileURLToPath(new URL("../stress/evidence.mjs", import.meta.url));
const TOKEN = "ya29.SECRET-ACCESS-TOKEN";
const RAW = "RAW-PROVIDER-BODY";
const PROJECT = "blossm-network-development";

// A report as a run that passed its own gates leaves it.
const FROM = Date.parse("2026-12-09T15:50:21.994Z");
const TO = Date.parse("2026-12-09T15:56:14.211Z");
const iso = (at) => new Date(at).toISOString();
const reportOf = (change = {}) => ({
  schema: 2,
  profile: "canary",
  runTag: "038f72",
  target: "development.blossm.network",
  startedAt: iso(FROM),
  endedAt: iso(TO),
  passed: false,
  clientPassed: true,
  incomplete: true,
  valid: true,
  evidence: {
    from: iso(FROM),
    to: iso(TO),
    drainedSeconds: 120,
    lastRequestAt: iso(TO - 120002),
    owner: null,
  },
  missing: [
    "queue backlog and dead letters after the two-minute drain: the owner's export for the run's window, attached with --attach",
  ],
  ...change,
});

const subscription = (id, policy) => ({
  name: `projects/${PROJECT}/subscriptions/${id}`,
  topic: `projects/${PROJECT}/topics/some-topic`,
  ackDeadlineSeconds: 600,
  ...(policy && {
    deadLetterPolicy: {
      deadLetterTopic: `projects/${PROJECT}/topics/event-dead-letters`,
      maxDeliveryAttempts: 20,
    },
  }),
});
const queue = (id) => ({
  name: `projects/${PROJECT}/locations/us-east1/queues/${id}`,
  state: "RUNNING",
});
const point = (start, end, value) => ({
  interval: { startTime: iso(start), endTime: iso(end) },
  value: { int64Value: String(value) },
});
const gauge = (kind, id, points) => ({
  metric: {
    type:
      kind == "queue"
        ? "cloudtasks.googleapis.com/queue/depth"
        : "pubsub.googleapis.com/subscription/num_undelivered_messages",
  },
  resource:
    kind == "queue"
      ? { type: "cloud_tasks_queue", labels: { project_id: PROJECT, queue_id: id, location: "us-east1" } }
      : { type: "pubsub_subscription", labels: { project_id: PROJECT, subscription_id: id } },
  metricKind: "GAUGE",
  valueType: "INT64",
  // Newest first, as the API gives them.
  points: points.map(([at, value]) => point(at, at, value)).reverse(),
});
const delta = (id, code, intervals) => ({
  metric: {
    type: "pubsub.googleapis.com/subscription/dead_letter_message_count",
    labels: { response_code: code },
  },
  resource: { type: "pubsub_subscription", labels: { project_id: PROJECT, subscription_id: id } },
  metricKind: "DELTA",
  valueType: "INT64",
  points: intervals.map(([start, end, value]) => point(start, end, value)).reverse(),
});
// Minute intervals from 30 seconds before the window to 30 seconds after.
const minutes = (values = []) => {
  const out = [];
  for (let start = FROM - 30000, at = 0; start < TO; start += 60000, at++)
    out.push([start, start + 60000, values[at] || 0]);
  return out;
};
const LAST_INTERVAL_END = minutes().at(-1)[1];

// A project and its metrics, as the tests' default: two subscriptions with
// a dead-letter policy, two without, and three queues. Each has a backlog
// sample from before the drain's end, one 20 seconds after it and one later.
// The counts of forwards are as sparse as Cloud Monitoring keeps them: one
// subscription has a point or two and the other no series at all.
const cloud = () => {
  const samples = (first = 0) => [[TO - 40000, 7], [TO + 20000, first], [TO + 50000, 9]];
  return {
    subscriptions: [
      subscription("command-b", true),
      subscription("command-a", true),
      subscription("projection-scenes"),
      subscription("event-dead-letters"),
    ],
    queues: [queue("event-store-core-session"), queue("command-core-group"), queue("view-store-scenes")],
    series: {
      "pubsub.googleapis.com/subscription/num_undelivered_messages": [
        gauge("subscription", "command-a", samples()),
        gauge("subscription", "command-b", samples()),
        gauge("subscription", "projection-scenes", samples()),
        gauge("subscription", "event-dead-letters", samples()),
      ],
      "cloudtasks.googleapis.com/queue/depth": [
        gauge("queue", "event-store-core-session", samples()),
        gauge("queue", "command-core-group", samples()),
        gauge("queue", "view-store-scenes", samples()),
      ],
      "pubsub.googleapis.com/subscription/dead_letter_message_count": [
        delta("command-a", "success", [minutes()[2]]),
        delta("command-a", "permission_denied", [minutes()[1]]),
      ],
    },
  };
};

// The run's directory, the commands and the requests, all made up. `world`
// is what the cloud holds, and may be changed by `after`, which is given
// each command once it has been answered. Series are given two to a page.
const stage = ({ world = cloud(), report = reportOf(), now = TO + 3600000, old, bend = {} } = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stress-evidence-"));
  fs.writeFileSync(path.join(dir, "report.json"), JSON.stringify(report));
  if (old) fs.writeFileSync(path.join(dir, "owner-evidence.json"), old);
  const seen = { commands: [], requests: [], sleeps: [] };
  let time = now;
  const run = async (command, args) => {
    seen.commands.push([command, ...args].join(" "));
    if (bend.run) {
      const given = await bend.run(args, seen.commands.length, world);
      if (given !== undefined) return given;
    }
    if (args[0] == "auth") return `${TOKEN}\n`;
    return JSON.stringify(args[0] == "pubsub" ? world.subscriptions : world.queues);
  };
  const request = async (url, init) => {
    seen.requests.push({ url, init });
    const params = new URL(url).searchParams;
    const metric = /^metric\.type = "([^"]+)"/.exec(params.get("filter"))[1];
    // As Cloud Monitoring reads an interval: a point is given when its end
    // is after the start asked for and no later than the end asked for.
    const [after, until] = ["interval.startTime", "interval.endTime"].map((key) => Date.parse(params.get(key)));
    const all = (typeof world.series == "function" ? world.series(time) : world.series)[metric].map((one) => ({
      ...one,
      points: Array.isArray(one.points)
        ? one.points.filter((each) => {
            const end = Date.parse(each?.interval?.endTime);
            return Number.isNaN(end) || (end > after && end <= until);
          })
        : one.points,
    }));
    const from = Number(params.get("pageToken")?.split(":")[1] || 0);
    let given = {
      status: 200,
      body: {
        timeSeries: all.slice(from, from + 2),
        ...(from + 2 < all.length && { nextPageToken: `page:${from + 2}` }),
        unit: "1",
      },
    };
    if (bend.request) given = (await bend.request(given, { metric, params, url })) || given;
    return {
      status: given.status,
      text: async () => (typeof given.body == "string" ? given.body : JSON.stringify(given.body)),
    };
  };
  return {
    dir,
    seen,
    world,
    file: path.join(dir, "owner-evidence.json"),
    collect: () =>
      collect({
        reportDir: dir,
        configFile,
        run,
        request,
        now: () => time,
        sleep: async (ms) => {
          seen.sleeps.push(ms);
          time += ms;
        },
      }),
  };
};

// A refusal: it says why, and the directory is as it was, an older evidence
// file byte for byte.
const OLD = '{"older":"evidence, as it was"}\n';
const refuses = async (options, pattern) => {
  const staged = stage({ old: OLD, ...options });
  let message;
  await assert.rejects(staged.collect(), (error) => {
    message = error.message;
    return pattern.test(message);
  }, `${pattern}`);
  assert.equal(fs.readFileSync(staged.file, "utf8"), OLD);
  assert.deepEqual(fs.readdirSync(staged.dir).sort(), ["owner-evidence.json", "report.json"]);
  assert.ok(!message.includes(TOKEN) && !message.includes(RAW), "a refusal repeats the token or an answer");
  return { ...staged, message };
};
const change = (fn) => {
  const world = cloud();
  fn(world);
  return { world };
};
const seriesOf = (world, metric) => world.series[`${metric}`];
const UNDELIVERED = "pubsub.googleapis.com/subscription/num_undelivered_messages";
const DEPTH = "cloudtasks.googleapis.com/queue/depth";
const FORWARDED = "pubsub.googleapis.com/subscription/dead_letter_message_count";

test("all readings zero: every subscription and queue is in the evidence, from every page, and the run passes with it", async () => {
  const staged = stage();
  const { file, evidence } = await staged.collect();
  assert.equal(file, staged.file);
  assert.deepEqual(evidence, {
    // The run's window, out to the backlog samples read after it.
    window: { from: iso(FROM), to: iso(TO + 20000) },
    subscriptions: {
      "command-a": { backlog: 0, deadLetters: 0 },
      "command-b": { backlog: 0, deadLetters: 0 },
      "event-dead-letters": { backlog: 0, deadLetters: null },
      "projection-scenes": { backlog: 0, deadLetters: null },
    },
    queues: {
      "command-core-group": { backlog: 0, deadLetters: null },
      "event-store-core-session": { backlog: 0, deadLetters: null },
      "view-store-scenes": { backlog: 0, deadLetters: null },
    },
  });
  // Written whole, with nothing else left in the directory.
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), evidence);
  assert.deepEqual(fs.readdirSync(staged.dir).sort(), ["owner-evidence.json", "report.json"]);

  // Every page of each metric, each asked for once.
  const pages = staged.seen.requests.map(({ url }) => {
    const params = new URL(url).searchParams;
    return `${/"([^"]+)"/.exec(params.get("filter"))[1].split("/").at(-1)} ${params.get("pageToken") || "first"}`;
  });
  assert.deepEqual(pages, [
    "num_undelivered_messages first",
    "num_undelivered_messages page:2",
    "depth first",
    "depth page:2",
    "dead_letter_message_count first",
  ]);
  // Asked for without waiting: the run was an hour ago.
  assert.deepEqual(staged.seen.sleeps, [0, 0]);

  // The real `attach` takes it, and the run passes.
  const attached = attach(reportOf(), evidence);
  assert.deepEqual([attached.passed, attached.incomplete], [true, false]);
});

test("backlog is each resource's first sample after the drain, not one from before it and not a later one", async () => {
  const { world } = change((w) => {
    // 7 before the drain's end, 3 twenty seconds after it, 9 later.
    seriesOf(w, UNDELIVERED)[2] = gauge("subscription", "projection-scenes", [[TO - 40000, 7], [TO + 20000, 3], [TO + 50000, 9]]);
    // A sample at the very moment the drain ended, and one a minute after.
    seriesOf(w, DEPTH)[0] = gauge("queue", "event-store-core-session", [[TO, 4], [TO + 60000, 5]]);
  });
  const { evidence } = await stage({ world }).collect();
  assert.equal(evidence.subscriptions["projection-scenes"].backlog, 3);
  assert.equal(evidence.queues["event-store-core-session"].backlog, 4);
});

test("forwards are summed over the whole intervals that touch the window, and the window written is theirs", async () => {
  const { world } = change((w) => {
    const counted = minutes([1, 0, 2, 0, 0, 0, 4]);
    // An interval that ends as the window begins, and one that begins as it
    // ends, touch it at a point and are not of it.
    seriesOf(w, FORWARDED)[0] = delta("command-a", "success", [
      [FROM - 90000, FROM - 30000, 100],
      ...counted,
      [LAST_INTERVAL_END, LAST_INTERVAL_END + 60000, 100],
    ]);
    // The later samples are within the last interval.
  });
  const staged = stage({ world });
  const { evidence } = await staged.collect();
  assert.equal(evidence.subscriptions["command-a"].deadLetters, 7);
  assert.deepEqual(evidence.window, { from: iso(FROM - 30000), to: iso(LAST_INTERVAL_END) });
  // A reading above zero is evidence: it is written, and it fails the run.
  const attached = attach(reportOf(), JSON.parse(fs.readFileSync(staged.file, "utf8")));
  assert.deepEqual([attached.passed, attached.incomplete], [false, false]);
});

test("a backlog above zero is written, not refused, and fails the run when attached", async () => {
  const { world } = change((w) => {
    seriesOf(w, DEPTH)[1] = gauge("queue", "command-core-group", [[TO + 5000, 12]]);
  });
  const { evidence } = await stage({ world }).collect();
  assert.deepEqual(evidence.queues["command-core-group"], { backlog: 12, deadLetters: null });
  assert.equal(attach(reportOf(), evidence).passed, false);
});

test("the window written reaches the latest backlog sample when no subscription has a dead-letter policy", async () => {
  const { world } = change((w) => {
    w.subscriptions = [subscription("projection-scenes"), subscription("event-dead-letters")];
    w.series[UNDELIVERED] = w.series[UNDELIVERED].slice(2);
    w.series[FORWARDED] = [];
  });
  const { evidence } = await stage({ world }).collect();
  assert.deepEqual(evidence.window, { from: iso(FROM), to: iso(TO + 20000) });
  assert.deepEqual(
    Object.values(evidence.subscriptions).map(({ deadLetters }) => deadLetters),
    [null, null]
  );
  assert.equal(attach(reportOf(), evidence).passed, true);
});

test("a count of forwards that is not there is nothing forwarded: no series, a series of failures only, gaps", async () => {
  // command-b has no series at all, and command-a one point.
  const { evidence } = await stage().collect();
  assert.deepEqual(evidence.subscriptions["command-a"], { backlog: 0, deadLetters: 0 });
  assert.deepEqual(evidence.subscriptions["command-b"], { backlog: 0, deadLetters: 0 });
  assert.equal(attach(reportOf(), evidence).passed, true);

  // No series of forwards for anything.
  const none = await stage(change((w) => (w.series[FORWARDED] = []))).collect();
  assert.equal(none.evidence.subscriptions["command-a"].deadLetters, 0);
  // Only a series of failures to forward, all zero.
  const failures = await stage(change((w) => w.series[FORWARDED].shift())).collect();
  assert.equal(failures.evidence.subscriptions["command-a"].deadLetters, 0);

  // Points with gaps between them, before them and after them: what is
  // there is summed, and the window written is out to the points counted.
  const whole = minutes([0, 2, 0, 0, 5, 0, 1]);
  const gaps = await stage(
    change((w) => (w.series[FORWARDED][0] = delta("command-a", "success", [whole[1], whole[4], whole[6]])))
  ).collect();
  assert.equal(gaps.evidence.subscriptions["command-a"].deadLetters, 8);
  assert.deepEqual(gaps.evidence.window, { from: iso(FROM), to: iso(LAST_INTERVAL_END) });
  assert.equal(attach(reportOf(), gaps.evidence).passed, false);

  // Two intervals that share time would be counted twice, and are refused.
  await refuses(
    change(
      (w) =>
        (w.series[FORWARDED][0] = delta("command-a", "success", [
          whole[2],
          [whole[3][0] - 1000, whole[3][1], 0],
        ]))
    ),
    /intervals .* for command-a overlap/
  );
});

test("the forwards are read once, and only when any late point would have shown", async () => {
  // Run 30 seconds after the drain ended. A forward of the run's last
  // minute shows 5 minutes after it.
  const world = cloud();
  const early = world.series;
  const late = {
    ...early,
    [FORWARDED]: [delta("command-b", "success", [[TO - 60000, TO, 3]])],
  };
  world.series = (time) => (time >= TO + 300000 ? late : early);
  const staged = stage({ world, now: TO + 30000 });
  const { evidence } = await staged.collect();
  assert.equal(evidence.subscriptions["command-b"].deadLetters, 3);
  // To a minute after the drain for the backlog, then to 6 minutes after it.
  assert.deepEqual(staged.seen.sleeps, [30000, 300000]);
  const forwards = staged.seen.requests.filter(({ url }) => url.includes("dead_letter_message_count"));
  assert.equal(forwards.length, 1);
});

test("a failure to forward to the dead letters is refused: the forwards counted are then not all that was given up on", async () => {
  const { message } = await refuses(
    change((w) => (w.series[FORWARDED][1] = delta("command-a", "permission_denied", [[FROM, FROM + 60000, 1]]))),
    /^command-a failed to forward to its dead letters \(permission_denied\)/
  );
  assert.ok(!message.includes(RAW));
});

test("a backlog that is missing or only from before the drain is refused, and named", async () => {
  await refuses(
    change((w) => w.series[DEPTH].pop()),
    /^no cloudtasks\.googleapis\.com\/queue\/depth sample for view-store-scenes in the minute after the drain ended$/
  );
  // Only a sample from before the drain's end.
  await refuses(
    change((w) => (w.series[UNDELIVERED][3] = gauge("subscription", "event-dead-letters", [[TO - 1, 0]]))),
    /^no pubsub\.googleapis\.com\/subscription\/num_undelivered_messages sample for event-dead-letters in the minute after/
  );
  // Only one from more than a sampling period after it.
  await refuses(
    change((w) => (w.series[DEPTH][0] = gauge("queue", "event-store-core-session", [[TO + 60001, 0]]))),
    /sample for event-store-core-session/
  );
  // A series with no points at all.
  await refuses(
    change((w) => (w.series[DEPTH][0] = gauge("queue", "event-store-core-session", []))),
    /sample for event-store-core-session/
  );
});

test("a value that is not a count is refused: negative, fractional, too large, or not INT64", async () => {
  for (const value of ["-1", "1.5", "9007199254740993", "", "0x10", null, 1.5, true]) {
    await refuses(
      change((w) => (w.series[UNDELIVERED][0].points[1].value = { int64Value: value })),
      /^a value of .*num_undelivered_messages for command-a is not a count$/
    );
    await refuses(
      change((w) => (w.series[FORWARDED][0].points[0].value = { int64Value: value })),
      /^a value of .*dead_letter_message_count for command-a is not a count$/
    );
  }
  await refuses(
    change((w) => (w.series[DEPTH][0].valueType = "DOUBLE")),
    /for event-store-core-session is not GAUGE counts$/
  );
  await refuses(
    change((w) => (w.series[FORWARDED][0].metricKind = "CUMULATIVE")),
    /for command-a is not DELTA counts$/
  );
  await refuses(
    change((w) => (w.series[DEPTH][0].points[0].interval = { endTime: "soon" })),
    /has no time$/
  );
});

test("a series labelled as something else, twice for one resource, or for a resource not listed is refused", async () => {
  for (const [bend, pattern] of [
    [(w) => (w.series[UNDELIVERED][0].resource.labels.project_id = "another-project"), /is labelled as something else$/],
    [(w) => (w.series[UNDELIVERED][0].resource.type = "pubsub_topic"), /is labelled as something else$/],
    [(w) => (w.series[UNDELIVERED][0].metric.type = DEPTH), /is labelled as something else$/],
    [(w) => delete w.series[UNDELIVERED][0].resource.labels.subscription_id, /is labelled as something else$/],
    [(w) => (w.series[UNDELIVERED][0].resource.labels.subscription_id = `x ${RAW}`), /is labelled as something else$/],
    [(w) => (w.series[DEPTH][0].resource.labels.location = "us-central1"), /is labelled as something else$/],
    [(w) => w.series[DEPTH].push(structuredClone(w.series[DEPTH][0])), /has two series for event-store-core-session$/],
    [(w) => w.series[FORWARDED].push(structuredClone(w.series[FORWARDED][0])), /has two success series for command-a$/],
    [(w) => w.series[DEPTH].push(gauge("queue", "a-queue-not-listed", [[TO + 1000, 0]])), /a series for a-queue-not-listed, which is not among the queues listed$/],
    [(w) => w.series[UNDELIVERED].push(gauge("subscription", "__proto__", [[TO + 1000, 0]])), /a series for __proto__, which is not among/],
    [(w) => w.series[FORWARDED].push(delta("projection-scenes", "success", minutes())), /a series for projection-scenes, which is not a subscription listed with a dead-letter policy$/],
    [(w) => delete w.series[FORWARDED][1].metric.labels, /has no response_code$/],
  ])
    await refuses(change(bend), pattern);
});

test("an answer that is an error, partial or not an answer is refused, without its body being repeated", async () => {
  const answering = (given) => ({ bend: { request: () => given } });
  // What kind of refusal it was is said, and nothing of the answer, which
  // can name the account, readable or not.
  const address = "someone@example.com";
  for (const body of [{ error: { status: "PERMISSION_DENIED", message: `${RAW} ${address}` } }, `<html>${RAW} ${address}`]) {
    const denied = await refuses(
      answering({ status: 403, body }),
      /^Cloud Monitoring refused pubsub\.googleapis\.com\/subscription\/num_undelivered_messages: permission denied: the account signed in needs roles\/pubsub\.viewer, roles\/cloudtasks\.viewer and roles\/monitoring\.viewer on blossm-network-development$/
    );
    const expired = await refuses(
      answering({ status: 401, body }),
      /^Cloud Monitoring refused .*: the login has expired or is missing: run `gcloud auth login`$/
    );
    assert.ok(!denied.message.includes("@") && !expired.message.includes("@"));
  }
  await refuses(answering({ status: 500, body: RAW }), /^Cloud Monitoring answered 500 for /);
  await refuses(answering({ status: 200, body: `<html>${RAW}` }), /^Cloud Monitoring gave no readable answer for /);
  await refuses(answering({ status: 200, body: [] }), /answer for .* is not one$/);
  await refuses(answering({ status: 200, body: { timeSeries: { note: RAW } } }), /answer for .* is not one$/);
  await refuses(
    { bend: { request: () => { throw new Error(`connect failed with ${TOKEN}`); } } },
    /^Cloud Monitoring gave no readable answer for /
  );
  for (const partial of ["executionErrors", "unreachable"]) {
    const { message } = await refuses(
      { bend: { request: (given) => ({ ...given, body: { ...given.body, [partial]: [{ code: 14, message: RAW }] } }) } },
      new RegExp(`is partial: it has ${partial}$`)
    );
    assert.match(message, /num_undelivered_messages/);
    // Not an empty list, which says nothing was left out.
    await stage({ bend: { request: (given) => ({ ...given, body: { ...given.body, [partial]: [] } }) } }).collect();
  }
});

test("pages that do not end are refused: a token given twice, or one that is no token", async () => {
  await refuses(
    { bend: { request: (given, { params }) => (params.get("pageToken") ? { ...given, body: { ...given.body, nextPageToken: "page:2" } } : given) } },
    /^Cloud Monitoring's pages for .*num_undelivered_messages do not end$/
  );
  await refuses(
    { bend: { request: (given) => ({ ...given, body: { ...given.body, nextPageToken: 7 } }) } },
    /pages for .* do not end$/
  );
});

test("an inventory that is empty, unreadable, of another project or place, or holds a name twice is refused", async () => {
  for (const [bend, pattern] of [
    [(w) => (w.subscriptions = []), /^no subscriptions were listed$/],
    [(w) => (w.queues = []), /^no queues were listed$/],
    [(w) => (w.queues = { queues: [] }), /^no queues were listed$/],
    [(w) => (w.subscriptions[0].name = "projects/another-project/subscriptions/command-b"), /^one of the subscriptions is not named as one of blossm-network-development$/],
    [(w) => (w.queues[0].name = `projects/${PROJECT}/locations/us-central1/queues/x`), /^one of the queues is not named as one of blossm-network-development in us-east1$/],
    [(w) => (w.queues[0].name = `projects/${PROJECT}/locations/us-east1/queues/a/b`), /^one of the queues is not named/],
    [(w) => delete w.subscriptions[1].name, /^one of the subscriptions is not named/],
    [(w) => w.subscriptions.push(subscription("command-a")), /^one of the subscriptions is listed twice$/],
    [(w) => (w.subscriptions[0].deadLetterPolicy = {}), /^the dead-letter policy of the subscription command-b cannot be read$/],
  ])
    await refuses(change(bend), pattern);
  // A listing that is not JSON.
  await refuses(
    { bend: { run: (args) => (args[0] == "tasks" ? `ERROR ${RAW}` : undefined) } },
    /^gcloud could not list the queues: it failed for another reason: run `gcloud tasks queues list --project=blossm-network-development --location=us-east1 --format=json` to see why$/
  );
});

test("a gcloud that fails is refused with the kind of failure, and nothing of what it printed", async () => {
  const address = "someone@example.com";
  // A command that fails as execFile says it: a code, and what was printed.
  const failing = (which, code, stderr) => ({
    bend: {
      run: (args) => {
        if (args[0] == which)
          throw Object.assign(new Error(`Command failed: gcloud ${RAW} ${address}\n${stderr}`), { code, stderr });
      },
    },
  });
  const denied = `ERROR: (gcloud.pubsub.subscriptions.list) User [${address}] does not have permission to access projects instance [blossm-network-development] (or it may not exist): ${RAW}\n- '@type': type.googleapis.com/google.rpc.ErrorInfo\n  reason: IAM_PERMISSION_DENIED\n  status: PERMISSION_DENIED`;
  const logins = [
    `ERROR: (gcloud.auth.print-access-token) There was a problem refreshing your current auth tokens: Reauthentication failed. cannot prompt during non-interactive execution. ${RAW}\nPlease run:\n\n  $ gcloud auth login\n\nto obtain new credentials for [${address}].`,
    `ERROR: (gcloud.tasks.queues.list) You do not currently have an active account selected. ${RAW}`,
    `ERROR: (gcloud.auth.print-access-token) Reauthentication required. ${RAW} ${address}`,
  ];
  const ROLES = /permission denied: the account signed in needs roles\/pubsub\.viewer, roles\/cloudtasks\.viewer and roles\/monitoring\.viewer on blossm-network-development$/;
  const LOGIN = /the login has expired or is missing: run `gcloud auth login`$/;
  const NONE = /gcloud is not installed, or is not on the PATH$/;
  const commands = {
    pubsub: ["gcloud could not list the subscriptions", "gcloud pubsub subscriptions list --project=blossm-network-development --format=json"],
    tasks: ["gcloud could not list the queues", "gcloud tasks queues list --project=blossm-network-development --location=us-east1 --format=json"],
    // By hand the token is thrown away, not shown.
    auth: ["gcloud gave no access token", "gcloud auth print-access-token > /dev/null"],
  };
  for (const [which, [what, byHand]] of Object.entries(commands)) {
    const cases = [
      [1, denied, ROLES],
      ...logins.map((stderr) => [1, stderr, LOGIN]),
      // Not found: whatever else is said.
      ["ENOENT", "", NONE],
      ["ENOENT", denied, NONE],
      // Anything else, with or without anything printed, or with a failure
      // that carries neither a code nor what was printed.
      [1, `ERROR: (gcloud) ${RAW} for ${address}`, /it failed for another reason: run `(.*)` to see why$/],
      [null, undefined, /it failed for another reason: run `(.*)` to see why$/],
      ["EACCES", 7, /it failed for another reason: run `(.*)` to see why$/],
    ];
    for (const [code, stderr, pattern] of cases) {
      const { message } = await refuses(failing(which, code, stderr), pattern);
      assert.ok(message.startsWith(`${what}: `), message);
      for (const leaked of ["@", "ERROR", "User [", "Command failed", RAW, TOKEN])
        assert.ok(!message.includes(leaked), `${leaked} in: ${message}`);
      const shown = pattern.exec(message)[1];
      if (shown !== undefined) assert.equal(shown, byHand);
    }
  }
});

test("no access token, or anything but one, is refused before any request", async () => {
  for (const given of ["", "\n", "two words\n"]) {
    const { seen } = await refuses({ bend: { run: (args) => (args[0] == "auth" ? given : undefined) } }, /^gcloud gave no access token$/);
    assert.equal(seen.requests.length, 0);
  }
});

test("an inventory that changed while it was read is refused: a subscription, a queue, a dead-letter policy", async () => {
  // The third and fourth commands are the token and nothing: the second
  // listing is the fourth and fifth.
  const changing = (fn) => ({ bend: { run: (args, count, world) => void (count == 3 && fn(world)) } });
  for (const fn of [
    (w) => w.subscriptions.push(subscription("command-c", true)),
    (w) => w.queues.pop(),
    (w) => delete w.subscriptions[0].deadLetterPolicy,
    (w) => (w.subscriptions[2] = subscription("projection-scenes", true)),
    (w) => (w.subscriptions[1].deadLetterPolicy.deadLetterTopic = `projects/${PROJECT}/topics/another`),
    (w) => (w.subscriptions[1].deadLetterPolicy.maxDeliveryAttempts = 5),
  ]) {
    const { seen } = await refuses(changing(fn), /^the subscriptions, the queues or a dead-letter policy changed while they were read$/);
    assert.equal(seen.commands.length, 5);
  }
  // The same in another order is the same.
  await stage(changing((w) => (w.subscriptions.reverse(), w.queues.reverse()))).collect();
});

test("a report that evidence cannot be for is refused before any command is run", async () => {
  const base = reportOf();
  const evidence = (more) => ({ evidence: { ...base.evidence, ...more } });
  for (const [report, pattern] of [
    [reportOf({ schema: 1 }), /not a canary's of schema 2$/],
    [reportOf({ profile: "soak" }), /not a canary's of schema 2$/],
    [reportOf({ target: "blossm.network" }), /^the report is not of development\.blossm\.network$/],
    [reportOf({ clientPassed: false, incomplete: false }), /^the run failed or was not valid/],
    [reportOf({ valid: false, incomplete: false }), /^the run failed or was not valid/],
    [reportOf(evidence({ owner: { pass: true } })), /^the report already has its evidence$/],
    [reportOf({ incomplete: false, passed: true }), /^the report already has its evidence$/],
    [reportOf(evidence({ to: "soon" })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ to: "2026-12-09T15:56:14Z" })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ from: iso(TO), to: iso(FROM) })), /window is not a whole run and its drain$/],
    // The window is the report's own start and end, to the millisecond: a
    // wider one would read the backlog later than the drain.
    [reportOf(evidence({ from: iso(FROM + 1) })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ from: iso(FROM - 1) })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ to: iso(TO - 1) })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ to: iso(TO + 1) })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ to: iso(TO + 600000) })), /window is not a whole run and its drain$/],
    [reportOf({ endedAt: iso(TO - 1) }), /window is not a whole run and its drain$/],
    [reportOf(evidence({ drainedSeconds: 0 })), /window is not a whole run and its drain$/],
    [reportOf(evidence({ lastRequestAt: iso(TO - 119999) })), /window is not a whole run and its drain$/],
    [reportOf({ evidence: undefined }), /^the report is not a canary's$/],
    [[], /^the report is not a canary's$/],
  ]) {
    const { seen } = await refuses({ report }, pattern);
    assert.deepEqual(seen.commands, []);
  }
  assert.deepEqual(windowOf(base), { from: FROM, to: TO });

  // No report at all.
  const staged = stage();
  fs.rmSync(path.join(staged.dir, "report.json"));
  await assert.rejects(staged.collect(), /^Error: the report or config\.yaml could not be read$/);
  assert.deepEqual(staged.seen.commands, []);
});

test("the project and location are the configuration's, and another configuration is refused", () => {
  const config = {
    network: "blossm.network",
    environmentPrefixes: { development: "development." },
    vendors: { cloud: { gcp: { projects: { development: PROJECT }, defaults: { region: "us-east1" } } } },
  };
  assert.deepEqual(placeOf(config), { project: PROJECT, location: "us-east1" });
  const other = (fn) => {
    const changed = structuredClone(config);
    fn(changed);
    return changed;
  };
  assert.throws(() => placeOf(other((c) => (c.vendors.cloud.gcp.projects.development = "blossm-network"))), /development project is not blossm-network-development$/);
  assert.throws(() => placeOf(other((c) => (c.vendors.cloud.gcp.defaults.region = "us-central1"))), /region is not us-east1$/);
  assert.throws(() => placeOf(other((c) => (c.environmentPrefixes.development = ""))), /development network is not development\.blossm\.network$/);
  assert.throws(() => placeOf({}), /development network is not/);
});

test("the commands name the configured project and location and nothing else, and the token goes in one header only", async () => {
  const staged = stage();
  await staged.collect();
  assert.deepEqual(staged.seen.commands, [
    "gcloud pubsub subscriptions list --project=blossm-network-development --format=json",
    "gcloud tasks queues list --project=blossm-network-development --location=us-east1 --format=json",
    "gcloud auth print-access-token",
    "gcloud pubsub subscriptions list --project=blossm-network-development --format=json",
    "gcloud tasks queues list --project=blossm-network-development --location=us-east1 --format=json",
  ]);
  const filters = new Set();
  for (const { url, init } of staged.seen.requests) {
    const parsed = new URL(url);
    assert.equal(
      `${parsed.origin}${parsed.pathname}`,
      "https://monitoring.googleapis.com/v3/projects/blossm-network-development/timeSeries"
    );
    assert.deepEqual(
      [...parsed.searchParams.keys()].filter((key) => key != "pageToken").sort(),
      ["filter", "interval.endTime", "interval.startTime", "view"]
    );
    filters.add(parsed.searchParams.get("filter"));
    assert.ok(!url.includes(TOKEN));
    assert.deepEqual(init, {
      method: "GET",
      headers: { authorization: `Bearer ${TOKEN}` },
      redirect: "error",
    });
  }
  // One metric and one kind of resource each: never every series there is.
  assert.deepEqual([...filters], [
    'metric.type = "pubsub.googleapis.com/subscription/num_undelivered_messages" AND resource.type = "pubsub_subscription"',
    'metric.type = "cloudtasks.googleapis.com/queue/depth" AND resource.type = "cloud_tasks_queue"',
    'metric.type = "pubsub.googleapis.com/subscription/dead_letter_message_count" AND resource.type = "pubsub_subscription"',
  ]);
  // The backlog is asked for over the minute after the drain, from a
  // millisecond before its end so that a sample at that very moment is
  // given, and the forwards over the window and a minute either side.
  const intervals = staged.seen.requests.map(({ url }) => {
    const params = new URL(url).searchParams;
    return [params.get("interval.startTime"), params.get("interval.endTime")];
  });
  assert.deepEqual(intervals[0], [iso(TO - 1), iso(TO + 60000)]);
  assert.deepEqual(intervals[2], [iso(TO - 1), iso(TO + 60000)]);
  assert.deepEqual(intervals[4], [iso(FROM - 60000), iso(TO + 60000)]);
  assert.ok(!staged.seen.commands.join(" ").includes(TOKEN));
  assert.ok(!fs.readFileSync(staged.file, "utf8").includes(TOKEN));
});

test("readings are waited for: from a minute after the drain, every 15 seconds, and no longer than 6 minutes after it", async () => {
  // Run 30 seconds after the drain ended. A sample of after it shows 2
  // minutes 40 seconds after it.
  const appearing = (visibleFrom) => {
    const world = cloud();
    const whole = world.series;
    world.series = (time) =>
      time >= TO + visibleFrom
        ? whole
        : { ...whole, [DEPTH]: whole[DEPTH].map((one) => ({ ...one, points: one.points.slice(-1) })) };
    return world;
  };
  const staged = stage({ world: appearing(160000), now: TO + 30000 });
  const { evidence } = await staged.collect();
  assert.equal(evidence.queues["view-store-scenes"].backlog, 0);
  // 30 seconds to the first moment a sample can be there, then 15 at a time.
  // Then to 6 minutes after the drain, for the forwards.
  assert.deepEqual(staged.seen.sleeps, [30000, ...Array(7).fill(15000), 195000]);

  // Never there: asked for the last time 6 minutes after the drain.
  const never = await refuses(
    { world: appearing(Infinity), now: TO + 30000 },
    /^no cloudtasks\.googleapis\.com\/queue\/depth sample for command-core-group in the minute after the drain ended$/
  );
  assert.deepEqual(never.seen.sleeps, [30000, ...Array(20).fill(15000)]);
  // What is wrong and will not get better is refused at once.
  const wrong = await refuses(
    { ...change((w) => (w.series[DEPTH][0].valueType = "DOUBLE")), now: TO + 30000 },
    /not GAUGE counts$/
  );
  assert.deepEqual(wrong.seen.sleeps, [30000]);
});

test("neither the token nor an answer's body is in what is written, whatever went wrong", async () => {
  // Every answer carries a marked text beside what it should.
  const staged = stage({
    bend: { request: (given) => ({ ...given, body: { ...given.body, note: RAW, debug: { token: TOKEN } } }) },
  });
  const { evidence } = await staged.collect();
  const written = fs.readFileSync(staged.file, "utf8");
  assert.ok(!written.includes(TOKEN) && !written.includes(RAW));
  assert.deepEqual(Object.keys(evidence), ["window", "subscriptions", "queues"]);
});

// From here on the command itself, in a process of its own whose PATH holds
// a `gcloud` made here, which notes that it was run and lists nothing. The
// real gcloud cannot be found, and no request can be reached: the command
// stops at the empty listing.
const sandbox = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stress-evidence-cli-"));
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  const ran = path.join(dir, "gcloud-ran");
  fs.writeFileSync(path.join(bin, "gcloud"), `#!/bin/sh\necho "$@" >> "${ran}"\necho "[]"\n`, { mode: 0o755 });
  const node = (...args) =>
    spawnSync(process.execPath, args, { encoding: "utf8", env: { PATH: bin, HOME: dir } });
  return { dir, ran, node, cli: (...args) => node(script, ...args) };
};

test("loading the module runs no command and sends no request", () => {
  const { ran, node } = sandbox();
  const { status, stdout, stderr } = node(
    "--input-type=module",
    "-e",
    `let sent = 0;
     globalThis.fetch = () => { sent++; throw new Error("no request leaves a test"); };
     const loaded = await import(${JSON.stringify(script)});
     console.log(Object.keys(loaded).sort().join(), sent);`
  );
  assert.equal(stderr, "");
  assert.deepEqual([status, stdout], [0, "collect,placeOf,windowOf 0\n"]);
  assert.ok(!fs.existsSync(ran));
});

test("the command takes --report and nothing else, exits 2 on a refusal, and prints no more than why", () => {
  const { dir, ran, cli } = sandbox();
  const run = path.join(dir, "run");
  fs.mkdirSync(run);
  for (const args of [
    [],
    ["--report"],
    ["--report", run, "--project", "another"],
    ["--project", "another", "--report", run],
    ["--report", run, "--location=us-central1"],
    ["--report", "--dry"],
    [run],
  ]) {
    const { status, stdout, stderr } = cli(...args);
    assert.deepEqual([status, stdout, stderr], [2, "", "Usage: stress-evidence --report <a run's directory>\n"], args.join(" "));
  }
  // No report in the directory, then one that failed.
  assert.equal(cli("--report", run).stderr, "the report or config.yaml could not be read\n");
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(reportOf({ clientPassed: false })));
  const failed = cli("--report", run);
  assert.deepEqual([failed.status, failed.stderr], [2, "the run failed or was not valid: evidence cannot pass it\n"]);
  assert.ok(!fs.existsSync(ran));

  // A report it is for: the command made here is run, with the project the
  // configuration names, lists nothing, and that is refused.
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(reportOf()));
  const listed = cli("--report", run);
  assert.deepEqual([listed.status, listed.stdout, listed.stderr], [2, "", "no subscriptions were listed\n"]);
  assert.equal(
    fs.readFileSync(ran, "utf8"),
    "pubsub subscriptions list --project=blossm-network-development --format=json\n"
  );
  assert.deepEqual(fs.readdirSync(run), ["report.json"]);
});

test("the command tells a gcloud that was refused from one that is not there, and repeats nothing it printed", () => {
  const { dir, cli } = sandbox();
  const run = path.join(dir, "run");
  fs.mkdirSync(run);
  fs.writeFileSync(path.join(run, "report.json"), JSON.stringify(reportOf()));
  const gcloud = path.join(dir, "bin", "gcloud");
  // A gcloud made here that fails as one without the permission does.
  fs.writeFileSync(
    gcloud,
    `#!/bin/sh\necho "ERROR: User [someone@example.com] ${RAW} status: PERMISSION_DENIED" >&2\nexit 1\n`,
    { mode: 0o755 }
  );
  const denied = cli("--report", run);
  assert.deepEqual(
    [denied.status, denied.stdout, denied.stderr],
    [2, "", "gcloud could not list the subscriptions: permission denied: the account signed in needs roles/pubsub.viewer, roles/cloudtasks.viewer and roles/monitoring.viewer on blossm-network-development\n"]
  );
  // And none at all.
  fs.rmSync(gcloud);
  const none = cli("--report", run);
  assert.deepEqual(
    [none.status, none.stdout, none.stderr],
    [2, "", "gcloud could not list the subscriptions: gcloud is not installed, or is not on the PATH\n"]
  );
  assert.deepEqual(fs.readdirSync(run), ["report.json"]);
});
