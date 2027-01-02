// Deploys every procedure in dependency order, several at a time, checking
// each one. After a failure it starts nothing new and lets the rest finish.
//
//   node tools/deploy_all.mjs --plan            the order and what blocks each; no cloud access
//   node tools/deploy_all.mjs                   deploy every ready procedure
//   node tools/deploy_all.mjs --dry-run         build and test each without deploying
//   node tools/deploy_all.mjs --from <dir>      start at this procedure
//   node tools/deploy_all.mjs --jobs <n>        deploy at most n at a time, default 7
//   node tools/deploy_all.mjs --except <dir>    leave this procedure out, and what calls it; repeatable
//   node tools/deploy_all.mjs --only <dir>      deploy this procedure and no other; repeatable
//   node tools/deploy_all.mjs -e <environment>  default: config.yaml's defaultEnv
//
// Anything but --plan runs `blossm deploy` and gcloud as the active gcloud
// account.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
// The CLI's own rules, at the versions the pinned @blossm/cli deploys with.
import directCallees from "@blossm/merge-cli-template/src/direct_callees.js";
import operationHash from "@blossm/operation-hash";
import eventRules from "@blossm/merge-cli-template/src/event_rules.js";
import subscriptionName from "@blossm/merge-cli-template/src/write_build/steps/subscription_name.js";
import operationShortName from "@blossm/operation-short-name";
import { loadProcedures, SOURCE_FILES } from "./check_wiring.mjs";
import { OUT_OF_SCOPE } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// A build pulls the images of what its tests run against, and grants access
// on what its service calls, so those deploy first. Calls only go from a later
// kind to an earlier or the same one, which `order` asserts. Deploying kind by
// kind also puts the stores, facts and commands a gateway's suite signs in
// with ahead of every gateway, without repeating the CLI's list of them.
// A view store whose rows belong to groups asks a fact which groups a caller
// is in, so facts come before view stores.
export const KINDS = [
  "event-store",
  "fact",
  "view-store",
  "command",
  "projection",
  "view-composite",
  "job",
  "command-gateway",
  "fact-gateway",
  "view-gateway",
];
const VIEW_KINDS = [
  "view-store",
  "projection",
  "view-composite",
  "view-gateway",
];
const GATEWAY_ROUTES = {
  "command-gateway": "commands",
  "fact-gateway": "facts",
  "view-gateway": "views",
};

export const same = (a, b) =>
  ["procedure", "name", "domain", "service", "context"].every(
    (k) => (a[k] ?? null) == (b[k] ?? null)
  );

// Procedures in deploy order, each with `calls`: the procedures it needs
// deployed first, and `missing`: callees that are not in this repository.
const rank = (p) => KINDS.indexOf(p.config.procedure);

export const order = (procedures, { coreIsOwn = true } = {}) => {
  const sorted = [...procedures].sort(
    (a, b) => rank(a) - rank(b) || a.dir.localeCompare(b.dir)
  );
  for (const p of sorted) {
    if (rank(p) < 0)
      throw new Error(`${p.dir}: unknown procedure "${p.config.procedure}"`);
    p.calls = [];
    p.missing = [];
    for (const callee of directCallees(p.config, { coreIsOwn })) {
      const found = sorted.find((q) => same(q.config, callee));
      if (!found) p.missing.push(Object.values(callee).join("."));
      else if (rank(found) > rank(p))
        throw new Error(
          `${p.dir} calls ${found.dir}, a later kind. Reorder KINDS.`
        );
      else p.calls.push(found);
    }
  }
  const out = [];
  const visiting = new Set();
  const visit = (p) => {
    if (out.includes(p)) return;
    if (visiting.has(p)) throw new Error(`${p.dir} depends on itself`);
    visiting.add(p);
    p.calls.forEach(visit);
    visiting.delete(p);
    out.push(p);
  };
  sorted.forEach(visit);
  return out;
};

// Runs `deploy` on each procedure, at most `jobs` at a time. A procedure
// starts once everything it waits for has finished: what it calls, and every
// procedure of an earlier kind, for the reasons given at KINDS. Procedures
// that are not in the list are taken as deployed.
//
// After a failure nothing new starts; what is running finishes. Returns the
// procedures that did not succeed, in the order given: the first is where to
// resume from, because everything before it succeeded.
export const run = async (procedures, deploy, jobs) => {
  const done = new Set();
  const running = new Map();
  let failed = false;
  const waits = (p) =>
    procedures.some(
      (q) => !done.has(q) && (p.calls.includes(q) || rank(q) < rank(p))
    );
  for (;;) {
    for (const p of procedures) {
      if (failed || running.size >= jobs) break;
      if (done.has(p) || running.has(p) || waits(p)) continue;
      running.set(
        p,
        deploy(p).then((ok) => {
          running.delete(p);
          if (ok) done.add(p);
          else failed = true;
        })
      );
    }
    if (!running.size) break;
    await Promise.race(running.values());
  }
  return procedures.filter((p) => !done.has(p));
};

// Two builds that grant access or update a Pub/Sub subscription at the same
// moment: Google refuses the second and asks for it to be tried again.
export const conflicted = (output) =>
  /concurrent policy changes|the request raced with another user request/i.test(
    output
  );

// The procedures named, and every procedure that calls one of them. Takes
// the procedures in deploy order.
export const leftOut = (procedures, dirs) => {
  const out = new Set();
  for (const p of procedures)
    if (dirs.includes(p.dir) || p.calls.some((callee) => out.has(callee)))
      out.add(p);
  return out;
};

// What a run takes. Anything else is refused: a mistyped flag must not
// start a deploy of everything.
const FLAGS = {
  "--plan": 0,
  "--dry-run": 0,
  "--from": 1,
  "--jobs": 1,
  "--except": 1,
  "--only": 1,
  "-e": 1,
};
// Each flag given, with its values in order. Read once, so a flag's value is
// never taken for a flag, and a flag left without its value is refused.
export const flags = (argv) => {
  const given = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (!(name in FLAGS)) throw new Error(`deploy_all does not take ${name}`);
    given[name] ??= [];
    if (!FLAGS[name]) continue;
    const value = argv[++i];
    if (value == undefined || value.startsWith("-"))
      throw new Error(`${name} takes a value`);
    given[name].push(value);
  }
  return given;
};

// The procedures a run is of, in deploy order: the ones named, or all from
// `start` on.
export const chosen = (procedures, { only, start }) =>
  only.length
    ? procedures.filter((p) => only.includes(p.dir))
    : procedures.slice(start);

// What a procedure's operation hash is made from.
const operationParts = (config) =>
  [
    config.name,
    config.domain,
    config.service,
    config.context,
    config.procedure,
  ].filter(Boolean);

// The Cloud Run service name, as the CLI's caller bindings compute it.
export const serviceName = (config, region) => {
  const parts = operationParts(config);
  return `${region}-${operationShortName(parts)}-${operationHash(...parts)}`;
};

// The push subscriptions the deployments make, as the CLI's build names
// them: one per event a procedure runs on, each on the topic its event store
// publishes that action to, with the procedure it pushes to.
export const subscriptions = (procedures) =>
  procedures.flatMap((procedure) =>
    eventRules(procedure.config.events).map(({ id: topic }) => ({
      name: subscriptionName({
        name: procedure.config.name,
        context: procedure.config.context,
        procedure: procedure.config.procedure,
        operationHash: operationHash(...operationParts(procedure.config)),
        topic,
      }),
      topic,
      procedure,
    }))
  );

// The queues a projection's replay is worked off through, as the CLI's
// build names them: the replay's own, the plays it queues, and its view
// store's writes.
export const replayQueues = ({ name, context }) => {
  const of = `${context ? `${context}-` : ""}${name}`;
  return [`projection-${of}-replay`, `projection-${of}-play`, `view-store-${of}`];
};

// Why a procedure cannot be deployed correctly yet. Call in deploy order: a
// procedure is also blocked by a blocked callee.
export const blockers = (p, { app, env, source }) => {
  const gcp = app.vendors?.cloud?.gcp ?? {};
  const out = [];
  if (!p.config.runtimeServiceAccounts?.[env])
    out.push("names no runtime identity of its own");
  if (VIEW_KINDS.includes(p.config.procedure) && !app.vendors?.viewStore)
    out.push("no view store is configured");
  // ponytail: a text match on the call. Parse if a secret is ever read another way.
  if (/\bsecret\(/.test(source) && !gcp.secretsBuckets?.[env])
    out.push("reads a secret, and no secrets bucket is configured");
  const routes = p.config[GATEWAY_ROUTES[p.config.procedure]] ?? [];
  if (
    routes.some(
      (r) => Array.isArray(r.privileges) || Array.isArray(r.permissions)
    ) &&
    !gcp.rolesBuckets?.[env]
  )
    out.push(
      "has a route that needs a privilege, and no roles bucket is configured"
    );
  for (const name of p.missing) out.push(`calls ${name}, which is not here`);
  const waits = p.calls.filter((callee) => callee.blockers.length);
  if (waits.length)
    out.push(`waits for ${waits.map((callee) => callee.dir).join(", ")}`);
  return out;
};

export const plan = (root, env) => {
  const app = parse(fs.readFileSync(path.join(root, "config.yaml"), "utf8"));
  env ??= app.defaultEnv;
  const procedures = order(
    loadProcedures(root).filter(
      (p) =>
        p.config.procedure &&
        !OUT_OF_SCOPE.some((prefix) => p.dir.startsWith(prefix))
    ),
    // Without a core network of its own to call, this application is the core.
    { coreIsOwn: !app.core }
  );
  for (const p of procedures) {
    const source = SOURCE_FILES.map((f) => path.join(root, p.dir, f))
      .filter((f) => fs.existsSync(f))
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
    p.blockers = blockers(p, { app, env, source });
    p.region = p.config.region ?? app.vendors.cloud.gcp.defaults.region;
    p.service = serviceName(p.config, p.region);
    p.identity = p.config.runtimeServiceAccounts?.[env];
  }
  return { app, env, procedures };
};

const gcloud = (...args) =>
  execFileSync("gcloud", [...args, "--format=json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const describe = (p, project) => {
  try {
    return JSON.parse(
      gcloud(
        "run",
        "services",
        "describe",
        p.service,
        `--region=${p.region}`,
        `--project=${project}`
      )
    );
  } catch (error) {
    if (
      /NOT_FOUND|could not be found|Cannot find service/i.test(
        error.stderr ?? ""
      )
    )
      return null;
    throw error;
  }
};

// What is wrong with the service after its deploy; empty when it looks right.
const inspect = async (p, { project, urlId, before }) => {
  const service = describe(p, project);
  if (!service) return ["the service does not exist"];
  const problems = [];
  const { status, spec } = service;
  const revision = status.latestCreatedRevisionName;
  if (revision == before?.status.latestCreatedRevisionName)
    problems.push(`no new revision: still ${revision}`);
  if (status.latestReadyRevisionName != revision)
    problems.push(`revision ${revision} is not ready`);
  const ready = status.conditions?.find((c) => c.type == "Ready");
  if (ready?.status != "True")
    problems.push(`service is not ready: ${ready?.message ?? "no condition"}`);
  if (spec.template.spec.serviceAccountName != p.identity)
    problems.push(
      `runs as ${spec.template.spec.serviceAccountName}, not ${p.identity}`
    );
  // Gateways answer without an invoker. The others only answer their callers,
  // so for those the revision's own log is the evidence.
  if (p.config.procedure in GATEWAY_ROUTES) {
    const url = `https://${p.service}-${urlId}.${p.region}.run.app/_check-in`;
    const { status: code } = await fetch(url);
    if (code != 200) problems.push(`GET ${url} answered ${code}`);
  }
  const errors = JSON.parse(
    gcloud(
      "logging",
      "read",
      `resource.type="cloud_run_revision" AND resource.labels.revision_name="${revision}" AND severity>=ERROR`,
      "--limit=3",
      `--project=${project}`
    )
  );
  for (const e of errors)
    problems.push(
      `logged an error: ${(
        e.textPayload ?? JSON.stringify(e.jsonPayload ?? e.protoPayload?.status)
      ).slice(0, 300)}`
    );
  return problems;
};

const main = async (argv) => {
  const given = flags(argv);
  const flag = (name) => name in given;
  const value = (name) => given[name]?.[0];
  const { app, env, procedures } = plan(REPO, value("-e"));
  const from = value("--from")?.replace(/\/$/, "");
  const dirs = (name) =>
    (given[name] ?? [])
      .map((dir) => dir.replace(/\/$/, ""))
      .map((dir) => {
        if (!procedures.some((p) => p.dir == dir))
          throw new Error(`${name} ${dir} is not a procedure`);
        return dir;
      });
  const except = dirs("--except");
  const only = dirs("--only");
  if (only.length && (from || except.length))
    throw new Error("--only doesn't go with --from or --except");
  // A procedure asked for by name is deployed or the run fails.
  for (const p of procedures)
    if (only.includes(p.dir) && p.blockers.length)
      throw new Error(`--only ${p.dir} is blocked: ${p.blockers.join("; ")}`);
  const excepted = leftOut(procedures, except);
  const start = from ? procedures.findIndex((p) => p.dir == from) : 0;
  if (start < 0) throw new Error(`--from ${from} is not a procedure`);

  if (flag("--plan")) {
    procedures.forEach((p, i) => {
      console.log(
        `${String(i + 1).padStart(2)}. ${
          p.blockers.length ? "BLOCKED" : "ready  "
        } ${p.dir}  (${p.service})`
      );
      for (const b of p.blockers) console.log(`      ${b}`);
    });
    const ready = procedures.filter((p) => !p.blockers.length).length;
    console.log(
      `\n${env}: ${ready} ready, ${
        procedures.length - ready
      } blocked. Left out: ${OUT_OF_SCOPE.join(", ")}`
    );
    return 0;
  }

  const project = app.vendors.cloud.gcp.projects[env];
  const urlId = app.vendors.cloud.gcp.computeUrlIds[env];
  const dry = flag("--dry-run");
  const jobs = Number(value("--jobs") ?? 7);
  if (!Number.isInteger(jobs) || jobs < 1)
    throw new Error("--jobs takes a whole number, 1 or more");
  // Builds run side by side, so each writes to a file of its own.
  const logs = fs.mkdtempSync(path.join(os.tmpdir(), "deploy-all-"));
  console.log(`Up to ${jobs} at a time. Build output: ${logs}`);

  const deploy = async (p) => {
    console.log(`== ${p.dir}  (${p.service})`);
    const log = path.join(logs, `${p.service}.log`);
    const before = dry ? null : describe(p, project);
    let status;
    // ponytail: a conflict reruns the whole build. Retry the one grant in the
    // CLI's build step if conflicts become common.
    for (let tries = 0; tries < 3; tries++) {
      const out = fs.openSync(log, "w");
      status = await new Promise((resolve) =>
        spawn(
          path.join(REPO, "node_modules/.bin/blossm"),
          ["deploy", "-e", env, ...(dry ? ["--dry-run"] : [])],
          { cwd: path.join(REPO, p.dir), stdio: ["ignore", out, out] }
        )
          .on("error", () => resolve(null))
          .on("close", resolve)
      );
      fs.closeSync(out);
      if (status == 0 || !conflicted(fs.readFileSync(log, "utf8"))) break;
      console.log(`again ${p.dir}: another build changed the same access`);
    }
    const problems =
      status != 0
        ? [`blossm deploy exited with ${status}`]
        : dry
        ? []
        : await inspect(p, { project, urlId, before });
    for (const problem of problems) console.error(`FAIL ${p.dir}: ${problem}`);
    if (problems.length) console.error(`     output: ${log}`);
    else console.log(`ok ${p.dir}`);
    return !problems.length;
  };

  const picked = chosen(procedures, { only, start });
  const omitted = (p) => p.blockers.length || excepted.has(p);
  const skipped = picked.filter(omitted).map((p) => p.dir);
  const unfinished = await run(
    picked.filter((p) => !omitted(p)),
    deploy,
    jobs
  );
  if (unfinished.length) {
    console.error(
      `\nStopped with ${unfinished.length} not deployed. Fix what failed, then: node tools/deploy_all.mjs --from ${unfinished[0].dir}`
    );
    return 1;
  }
  if (skipped.length)
    console.log(
      `\nNot deployed, blocked (see --plan) or left out:\n  ${skipped.join(
        "\n  "
      )}`
    );
  return 0;
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await main(process.argv.slice(2));
