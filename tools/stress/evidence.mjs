// The owner's evidence for a stress canary run: what every Pub/Sub
// subscription and Cloud Tasks queue of the development project held once
// the run's drain was over, read from the cloud and written beside the
// run's report for `stress --attach`.
//
// Usage: node tools/stress/evidence.mjs --report <a run's directory>
//
// For the owner to run, and nobody else: it runs gcloud as whoever is signed
// in, to list the subscriptions and queues and to get an access token, and
// reads Cloud Monitoring with that token. The token is held in memory only.
// The project and the location come from config.yaml and no flag names
// another.
//
// It writes `owner-evidence.json` only when every reading is there. Anything
// missing, stale or doubtful is a refusal, exit 2, with nothing written: a
// reading that is not there is never written as zero. A count above zero is
// a reading, and is written: `--attach` makes the verdict. See
// tools/stress/README.md.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import { DEVELOPMENT } from "./canary.mjs";

// What the configuration has to say. The evidence is of this project and
// this location, as a run is of the development network.
const PROJECT = "blossm-network-development";
const LOCATION = "us-east1";
// A metric is sampled once a minute, and a sample can take four minutes to
// show: readings are asked for again every 15 seconds until 6 minutes after
// the drain.
const SAMPLING = 60000;
const ASK_AGAIN_AFTER = 15000;
const GIVE_UP_AFTER = 6 * 60000;
const DRAINED = 120;

const BACKLOG = {
  subscriptions: {
    metric: "pubsub.googleapis.com/subscription/num_undelivered_messages",
    resource: "pubsub_subscription",
    label: "subscription_id",
  },
  queues: {
    metric: "cloudtasks.googleapis.com/queue/depth",
    resource: "cloud_tasks_queue",
    label: "queue_id",
  },
};
const FORWARDS = {
  metric: "pubsub.googleapis.com/subscription/dead_letter_message_count",
  resource: "pubsub_subscription",
  label: "subscription_id",
};

// A refusal: nothing is written. One that says `again` is of a reading that
// may only not be there yet.
class Refusal extends Error {
  constructor(message, again = false) {
    super(message);
    this.again = again;
  }
}
const refuse = (message) => {
  throw new Refusal(message);
};
const notYet = (message) => {
  throw new Refusal(message, true);
};

const isObject = (value) =>
  value !== null && typeof value == "object" && !Array.isArray(value);
const instant = (value) => {
  const at = typeof value == "string" ? Date.parse(value) : NaN;
  return Number.isNaN(at) ? undefined : at;
};
const iso = (at) => new Date(at).toISOString();

// The report's window, or a refusal for a report evidence cannot be for.
export const windowOf = (report) => {
  if (!isObject(report) || !isObject(report.evidence)) refuse("the report is not a canary's");
  if (report.schema !== 2 || report.profile !== "canary")
    refuse("the report is not a canary's of schema 2");
  if (report.target !== DEVELOPMENT) refuse(`the report is not of ${DEVELOPMENT}`);
  if (report.clientPassed !== true || report.valid !== true)
    refuse("the run failed or was not valid: evidence cannot pass it");
  if (report.evidence.owner !== null || report.passed !== false || report.incomplete !== true)
    refuse("the report already has its evidence");
  const { evidence } = report;
  const [from, to, last, started, ended] = [
    evidence.from,
    evidence.to,
    evidence.lastRequestAt,
    report.startedAt,
    report.endedAt,
  ].map((value) => (instant(value) !== undefined && iso(instant(value)) === value ? instant(value) : NaN));
  // From the run's first request to the end of its two-minute drain, and
  // not a millisecond more: a later end would read the backlog later than
  // the drain.
  if (
    !(from === started && to === ended && from <= last) ||
    evidence.drainedSeconds !== DRAINED ||
    !(to - last >= DRAINED * 1000)
  )
    refuse("the report's evidence window is not a whole run and its drain");
  return { from, to };
};

// The project and location evidence is read from, or a refusal for a
// configuration that names others.
export const placeOf = (config) => {
  const gcp = config?.vendors?.cloud?.gcp;
  const target = `${config?.environmentPrefixes?.development}${config?.network}`;
  const [project, location] = [gcp?.projects?.development, gcp?.defaults?.region];
  if (target !== DEVELOPMENT) refuse(`config.yaml's development network is not ${DEVELOPMENT}`);
  if (project !== PROJECT) refuse(`config.yaml's development project is not ${PROJECT}`);
  if (location !== LOCATION) refuse(`config.yaml's region is not ${LOCATION}`);
  return { project, location };
};

const ID = /^[\w.-]{1,200}$/;

// Why a command or a request failed, as one of four kinds. What gcloud
// printed and what Cloud Monitoring answered are looked at for the kind and
// never repeated: either can hold the address of the account signed in.
const ROLES = `the account signed in needs roles/pubsub.viewer, roles/cloudtasks.viewer and roles/monitoring.viewer on ${PROJECT}`;
const DENIED = `permission denied: ${ROLES}`;
const LOGIN = "the login has expired or is missing: run `gcloud auth login`";
// `shown` is the command for the owner to run by hand. It holds no token.
const whyFailed = (error, shown) => {
  const stderr = typeof error?.stderr == "string" ? error.stderr : "";
  if (error?.code === "ENOENT") return "gcloud is not installed, or is not on the PATH";
  if (/PERMISSION_DENIED/.test(stderr)) return DENIED;
  if (/reauthenticat|gcloud auth login|credentialed accounts|active account/i.test(stderr))
    return LOGIN;
  return `it failed for another reason: run \`${shown}\` to see why`;
};

// Every subscription and queue there is, by id. A subscription is held with
// the dead-letter policy it has, or null.
const inventory = async ({ project, location }, run) => {
  const listed = async (what, args, prefix) => {
    let found;
    try {
      found = JSON.parse(await run("gcloud", args));
    } catch (error) {
      refuse(`gcloud could not list the ${what}: ${whyFailed(error, ["gcloud", ...args].join(" "))}`);
    }
    if (!Array.isArray(found) || !found.length) refuse(`no ${what} were listed`);
    const ids = found.map((entry) => {
      const name = isObject(entry) && typeof entry.name == "string" ? entry.name : "";
      const id = name.startsWith(prefix) ? name.slice(prefix.length) : "";
      if (!ID.test(id))
        refuse(`one of the ${what} is not named as one of ${project}${what == "queues" ? ` in ${location}` : ""}`);
      return id;
    });
    if (new Set(ids).size != ids.length) refuse(`one of the ${what} is listed twice`);
    // In the order of their ids, so that two listings can be set side by
    // side.
    return found
      .map((entry, at) => [ids[at], entry])
      .sort(([a], [b]) => (a < b ? -1 : 1));
  };
  const subscriptions = await listed(
    "subscriptions",
    ["pubsub", "subscriptions", "list", `--project=${project}`, "--format=json"],
    `projects/${project}/subscriptions/`
  );
  const queues = await listed(
    "queues",
    ["tasks", "queues", "list", `--project=${project}`, `--location=${location}`, "--format=json"],
    `projects/${project}/locations/${location}/queues/`
  );
  return {
    subscriptions: Object.fromEntries(
      subscriptions.map(([id, { deadLetterPolicy }]) => {
        if (deadLetterPolicy === undefined || deadLetterPolicy === null) return [id, null];
        if (
          !isObject(deadLetterPolicy) ||
          typeof deadLetterPolicy.deadLetterTopic != "string" ||
          !deadLetterPolicy.deadLetterTopic
        )
          refuse(`the dead-letter policy of the subscription ${id} cannot be read`);
        return [
          id,
          {
            deadLetterTopic: deadLetterPolicy.deadLetterTopic,
            maxDeliveryAttempts: deadLetterPolicy.maxDeliveryAttempts ?? null,
          },
        ];
      })
    ),
    queues: Object.fromEntries(queues.map(([id]) => [id, null])),
  };
};

// Every time series of one metric between two moments, page after page.
const series = async ({ project }, { metric, resource }, from, to, token, request) => {
  const found = [];
  const seen = new Set();
  for (let pageToken; ; ) {
    const url = new URL(`https://monitoring.googleapis.com/v3/projects/${project}/timeSeries`);
    url.search = new URLSearchParams({
      filter: `metric.type = "${metric}" AND resource.type = "${resource}"`,
      "interval.startTime": iso(from),
      "interval.endTime": iso(to),
      view: "FULL",
      ...(pageToken && { pageToken }),
    });
    let status;
    let text;
    try {
      const response = await request(url.href, {
        method: "GET",
        headers: { authorization: `Bearer ${token}` },
        redirect: "error",
      });
      status = response.status;
      text = await response.text();
    } catch {
      refuse(`Cloud Monitoring gave no readable answer for ${metric}`);
    }
    if (status == 403) refuse(`Cloud Monitoring refused ${metric}: ${DENIED}`);
    if (status == 401) refuse(`Cloud Monitoring refused ${metric}: ${LOGIN}`);
    if (status != 200) refuse(`Cloud Monitoring answered ${Number(status)} for ${metric}`);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      refuse(`Cloud Monitoring gave no readable answer for ${metric}`);
    }
    if (!isObject(body)) refuse(`Cloud Monitoring's answer for ${metric} is not one`);
    for (const partial of ["executionErrors", "unreachable"])
      if (body[partial] !== undefined && !(Array.isArray(body[partial]) && !body[partial].length))
        refuse(`Cloud Monitoring's answer for ${metric} is partial: it has ${partial}`);
    if (body.timeSeries !== undefined && !Array.isArray(body.timeSeries))
      refuse(`Cloud Monitoring's answer for ${metric} is not one`);
    found.push(...(body.timeSeries || []));
    if (body.nextPageToken === undefined || body.nextPageToken === "") return found;
    if (typeof body.nextPageToken != "string" || seen.has(body.nextPageToken))
      refuse(`Cloud Monitoring's pages for ${metric} do not end`);
    seen.add((pageToken = body.nextPageToken));
  }
};

// One series' resource id and points, each `{ start, end, value }`, oldest
// first. Refuses a series that is not of this metric, project and place, or
// a value that is not a count.
const read = ({ project, location }, { metric, resource, label }, kind, one) => {
  const labels = one?.resource?.labels;
  const id = labels?.[label];
  if (
    one?.metric?.type !== metric ||
    one?.resource?.type !== resource ||
    labels?.project_id !== project ||
    // An id is repeated in a refusal, so it has to be no more than a name.
    typeof id != "string" ||
    !ID.test(id) ||
    (resource == "cloud_tasks_queue" && labels.location !== location)
  )
    refuse(`a series of ${metric} is labelled as something else`);
  if (one.valueType !== "INT64" || one.metricKind !== kind || !Array.isArray(one.points))
    refuse(`the series of ${metric} for ${id} is not ${kind} counts`);
  const points = one.points.map((point) => {
    const raw = point?.value?.int64Value;
    const value = typeof raw == "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
    const end = instant(point?.interval?.endTime);
    const start = instant(point?.interval?.startTime ?? point?.interval?.endTime);
    if (!Number.isSafeInteger(value) || value < 0)
      refuse(`a value of ${metric} for ${id} is not a count`);
    if (end === undefined || start === undefined || start > end)
      refuse(`a point of ${metric} for ${id} has no time`);
    return { start, end, value };
  });
  return { id, code: one.metric.labels?.response_code, points: points.sort((a, b) => a.end - b.end) };
};

// One reading of everything, or a refusal.
const readings = async (place, held, { from, to }, token, request, now, sleep) => {
  // Backlog: for each resource, its first sample at or after the drain's
  // end and within one sampling period of it. What is asked for is from a
  // millisecond before the end: Cloud Monitoring leaves out a point at the
  // very start of what it is asked for.
  const backlog = {};
  const sampled = [];
  for (const kind of ["subscriptions", "queues"]) {
    const what = BACKLOG[kind];
    const byId = new Map();
    for (const one of await series(place, what, to - 1, to + SAMPLING, token, request)) {
      const { id, points } = read(place, what, "GAUGE", one);
      if (!Object.hasOwn(held[kind], id))
        refuse(`${what.metric} has a series for ${id}, which is not among the ${kind} listed`);
      if (byId.has(id)) refuse(`${what.metric} has two series for ${id}`);
      byId.set(id, points.find(({ end }) => end >= to && end <= to + SAMPLING));
    }
    backlog[kind] = Object.fromEntries(
      Object.keys(held[kind]).map((id) => {
        const point = byId.get(id);
        if (!point)
          notYet(`no ${what.metric} sample for ${id} in the minute after the drain ended`);
        sampled.push(point.end);
        return [id, point.value];
      })
    );
  }

  // Dead letters: for each subscription with a policy, the sum of what it
  // forwarded in the intervals that touch the window. Cloud Monitoring
  // keeps no series and no point for a count with nothing to count, so once
  // any late point would have shown, a point that is not there is nothing
  // forwarded. That rests on the answer being whole, which every page read
  // with nothing left out, every backlog above and the listing made again
  // afterwards stand for.
  await sleep(Math.max(0, to + GIVE_UP_AFTER - now()));
  const sums = new Map();
  let [first, last] = [from, to];
  for (const one of await series(place, FORWARDS, from - SAMPLING, to + SAMPLING, token, request)) {
    const { id, code, points } = read(place, FORWARDS, "DELTA", one);
    if (!Object.hasOwn(held.subscriptions, id) || !held.subscriptions[id])
      refuse(`${FORWARDS.metric} has a series for ${id}, which is not a subscription listed with a dead-letter policy`);
    const within = points.filter(({ start, end }) => start < to && end > from);
    if (code !== "success") {
      if (typeof code != "string") refuse(`a series of ${FORWARDS.metric} for ${id} has no response_code`);
      if (within.some(({ value }) => value > 0))
        refuse(`${id} failed to forward to its dead letters (${code.replace(/[^\w-]/g, "?").slice(0, 40)}): its count of forwards is not the whole of what it gave up on`);
      continue;
    }
    if (sums.has(id)) refuse(`${FORWARDS.metric} has two success series for ${id}`);
    within.forEach(({ start, end }, at) => {
      // Two intervals that share time would count it twice.
      if (at && start < within[at - 1].end)
        refuse(`the intervals of ${FORWARDS.metric} for ${id} overlap`);
      first = Math.min(first, start);
      last = Math.max(last, end);
    });
    const sum = within.reduce((total, { value }) => total + value, 0);
    if (!Number.isSafeInteger(sum)) refuse(`the forwards of ${id} are not a count`);
    sums.set(id, sum);
  }
  const forwards = Object.fromEntries(
    Object.entries(held.subscriptions).map(([id, policy]) => [id, policy ? sums.get(id) ?? 0 : null])
  );

  const window = { from: iso(first), to: iso(Math.max(last, ...sampled)) };
  if (!(Date.parse(window.to) >= to && Date.parse(window.from) <= from))
    refuse("the readings do not cover the run's window");
  const both = (kind) =>
    Object.fromEntries(
      Object.keys(held[kind]).map((id) => [
        id,
        { backlog: backlog[kind][id], deadLetters: kind == "subscriptions" ? forwards[id] : null },
      ])
    );
  return { window, subscriptions: both("subscriptions"), queues: both("queues") };
};

// Collects the evidence for the run in `reportDir` and writes it there.
// Answers the file and the evidence, or throws a refusal with nothing
// written. `run` runs a command and answers what it printed, or throws with
// the `code` it failed by and the `stderr` it printed, `request` is
// `fetch`, and `now` and `sleep` are the clock, in milliseconds.
export const collect = async ({ reportDir, configFile, run, request, now, sleep }) => {
  let report;
  let config;
  try {
    report = JSON.parse(fs.readFileSync(path.join(reportDir, "report.json"), "utf8"));
    config = parse(fs.readFileSync(configFile, "utf8"));
  } catch {
    refuse("the report or config.yaml could not be read");
  }
  const window = windowOf(report);
  const place = placeOf(config);

  const held = await inventory(place, run);
  let token;
  try {
    token = (await run("gcloud", ["auth", "print-access-token"])).trim();
  } catch (error) {
    // The command to run by hand throws the token away instead of showing it.
    refuse(
      `gcloud gave no access token: ${whyFailed(error, "gcloud auth print-access-token > /dev/null")}`
    );
  }
  if (!/^\S+$/.test(token)) refuse("gcloud gave no access token");

  // No sample of after the drain can be there before a sampling period has
  // passed. From then the backlog is asked for until it is whole, or until
  // any sample that is late would have shown. The forwards are read once,
  // after that moment.
  await sleep(Math.max(0, window.to + SAMPLING - now()));
  let evidence;
  for (;;) {
    try {
      evidence = await readings(place, held, window, token, request, now, sleep);
      break;
    } catch (error) {
      if (!(error instanceof Refusal)) refuse("a reading could not be made sense of");
      if (!error.again || now() + ASK_AGAIN_AFTER > window.to + GIVE_UP_AFTER) throw error;
      await sleep(ASK_AGAIN_AFTER);
    }
  }

  // The same subscriptions, queues and policies before and after.
  if (JSON.stringify(await inventory(place, run)) != JSON.stringify(held))
    refuse("the subscriptions, the queues or a dead-letter policy changed while they were read");

  const file = path.join(reportDir, "owner-evidence.json");
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx" });
    fs.renameSync(temporary, file);
  } catch {
    fs.rmSync(temporary, { force: true });
    refuse("the evidence could not be written");
  }
  return { file, evidence };
};

const main = async () => {
  const args = process.argv.slice(2);
  if (args.length != 2 || args[0] != "--report" || !args[1] || args[1].startsWith("--"))
    refuse("Usage: stress-evidence --report <a run's directory>");
  const reportDir = path.resolve(args[1]);
  const { file } = await collect({
    reportDir,
    configFile: fileURLToPath(new URL("../../config.yaml", import.meta.url)),
    run: (command, commandArgs) =>
      new Promise((resolve, reject) =>
        // What the command printed as its error goes with the failure, to
        // be told apart by and never printed.
        execFile(command, commandArgs, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
          error ? reject(Object.assign(error, { stderr })) : resolve(stdout)
        )
      ),
    request: fetch,
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  console.log(`Written to ${file}. Next:`);
  console.log(`yarn -s stress --attach ${file} --report ${reportDir}`);
};

if (process.argv[1] == fileURLToPath(import.meta.url))
  main().catch((error) => {
    // Only what was written here is printed: never a command's own output
    // or an answer's body.
    console.error(error instanceof Refusal ? error.message : "The evidence could not be collected");
    process.exitCode = 2;
  });
