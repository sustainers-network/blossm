import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  blockers,
  conflicted,
  chosen,
  leftOut,
  flags,
  order,
  plan,
  run,
  serviceName,
  replayQueues,
  subscriptions,
} from "../deploy_all.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

test("names the subscriptions as the deployed ones are named, each with its topic", () => {
  // The eleven that were listed on development on 2026-12-09, beside the
  // dead letters' own. A procedure added since has one more, not listed
  // here until it is deployed.
  const { procedures } = plan(REPO, "development");
  const names = subscriptions(procedures).map(({ name, topic }) => {
    assert.ok(name.endsWith(`-${topic}`));
    return name;
  });
  assert.equal(new Set(names).size, names.length);
  for (const live of [
    "answer-command-3117530284-answer.challenge.core",
    "apply-principal-command-3605159047-set-principal-roles.group.core",
    "create-command-3985184894-create.key.system",
    "password-command-3957561903-authenticate.challenge.core",
    "register-command-1198278340-register.node.system",
    "register-command-1706907547-register-username.account.core",
    "register-command-2541972388-register.scene.core",
    "scenes-projection-2772024607-delete.scene.core",
    "scenes-projection-2772024607-register.scene.core",
    "send-auth-code-command-2331781026-issue.challenge.core",
    "sessions-session-projection-3860535378-start.session.core",
  ])
    assert.ok(names.includes(live), live);
});

test("names a projection's queues as the deployed ones are named", () => {
  // The six that were listed on development on 2026-12-09.
  const { procedures } = plan(REPO, "development");
  const queues = (dir) => replayQueues(procedures.find((p) => p.dir == dir).config);
  assert.deepEqual(queues("views/stores/scenes/projection"), [
    "projection-scenes-replay",
    "projection-scenes-play",
    "view-store-scenes",
  ]);
  assert.deepEqual(queues("views/stores/sessions/projection"), [
    "projection-session-sessions-replay",
    "projection-session-sessions-play",
    "view-store-session-sessions",
  ]);
  // Each subscription comes with the procedure it pushes to.
  for (const { procedure } of subscriptions(procedures))
    assert.ok(["command", "projection"].includes(procedure.config.procedure));
});

test("names services as the deployed ones are named", () => {
  // The five live services, from docs/SESSION_START_DEPLOYMENT.md.
  const { procedures } = plan(REPO, "development");
  const name = (dir) => procedures.find((p) => p.dir == dir).service;
  assert.ok(name("facts/jwks").startsWith("us-east1-fact-jwks-"));
  assert.ok(name("facts/openid_configuration").startsWith("us-east1-fact-openid-configuration-"));
  assert.equal(name("fact_gateway"), "us-east1-fact-gateway-376707577");
  assert.equal(
    name("services/core/domains/session/commands/start"),
    "us-east1-command-core-session-star-3019999053"
  );
  assert.equal(
    name("services/core/domains/session/command_gateway"),
    "us-east1-command-gateway-core-sess-1816685483"
  );
  assert.equal(
    name("services/core/domains/session/event_store"),
    "us-east1-event-store-core-session-623237703"
  );
  assert.equal(
    serviceName({ procedure: "fact-gateway" }, "r"),
    "r-fact-gateway-376707577"
  );
});

test("orders every procedure after what it calls", () => {
  const { procedures } = plan(REPO, "development");
  const at = (p) => procedures.indexOf(p);
  for (const p of procedures)
    for (const callee of p.calls)
      assert.ok(at(callee) < at(p), `${callee.dir} before ${p.dir}`);
  // Every gateway comes after every store, fact and command.
  const kinds = procedures.map((p) => p.config.procedure);
  assert.ok(
    kinds.lastIndexOf("command") < kinds.findIndex((k) => k.endsWith("gateway"))
  );
  assert.equal(kinds[0], "event-store");
});

test("refuses a call from an earlier kind to a later one, and a cycle", () => {
  const command = (name, dependencies) => ({
    dir: name,
    config: {
      procedure: "command",
      name,
      domain: "d",
      service: "s",
      testing: { store: false, dependencies },
    },
  });
  const calls = (name) => ({
    procedure: "command",
    name,
    domain: "d",
    service: "s",
  });
  assert.throws(
    () =>
      order([
        {
          dir: "f",
          config: {
            procedure: "fact",
            name: "f",
            testing: { dependencies: [calls("a")] },
          },
        },
        command("a", []),
      ]),
    /later kind/
  );
  assert.throws(
    () => order([command("a", [calls("b")]), command("b", [calls("a")])]),
    /depends on itself/
  );
});

test("says what blocks a procedure", () => {
  const app = { vendors: { cloud: { gcp: {} } } };
  const store = { blockers: ["x"], dir: "store" };
  const gateway = {
    config: {
      procedure: "command-gateway",
      commands: [{ name: "a", privileges: ["create"] }],
    },
    calls: [store],
    missing: ["ghost.d.s.command"],
  };
  assert.deepEqual(
    blockers(gateway, {
      app,
      env: "development",
      source: "await deps.secret('k')",
    }),
    [
      "names no runtime identity of its own",
      "reads a secret, and no secrets bucket is configured",
      "has a route that needs a privilege, and no roles bucket is configured",
      "calls ghost.d.s.command, which is not here",
      "waits for store",
    ]
  );
  const ready = {
    config: {
      procedure: "command-gateway",
      commands: [{ name: "a", privileges: "none" }],
      runtimeServiceAccounts: { development: "a@b.iam.gserviceaccount.com" },
    },
    calls: [],
    missing: [],
  };
  assert.deepEqual(
    blockers(ready, { app, env: "development", source: "" }),
    []
  );
});

test("the fixtures stay out of a deployment's scan for procedures", async () => {
  // `blossm deploy` reads every blossm.yaml in the repository and stops at one
  // it cannot parse. It does not enter a directory that has a config.yaml.
  const { existsSync } = await import("node:fs");
  assert(
    existsSync(fileURLToPath(new URL("fixtures/config.yaml", import.meta.url)))
  );
});

test("deploys side by side, never ahead of what a procedure waits for", async () => {
  const { procedures } = plan(REPO, "development");
  const ready = procedures.filter((p) => !p.blockers.length);
  const kinds = ready.map((p) => p.config.procedure);
  const done = new Set();
  let running = 0;
  let most = 0;
  const unfinished = await run(
    ready,
    async (p) => {
      most = Math.max(most, ++running);
      for (const callee of p.calls)
        assert.ok(done.has(callee), `${callee.dir} before ${p.dir}`);
      // Every earlier kind is finished, not only started.
      for (const q of ready)
        if (
          kinds.indexOf(q.config.procedure) < kinds.indexOf(p.config.procedure)
        )
          assert.ok(done.has(q), `${q.dir} before ${p.dir}`);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      done.add(p);
      return true;
    },
    7
  );
  assert.deepEqual(unfinished, []);
  assert.equal(done.size, ready.length);
  assert.equal(most, 7);
});

test("starts nothing after a failure, and says where to resume", async () => {
  const { procedures } = plan(REPO, "development");
  const ready = procedures.filter((p) => !p.blockers.length);
  const started = [];
  const unfinished = await run(
    ready,
    async (p) => {
      started.push(p);
      await new Promise((resolve) => setImmediate(resolve));
      return p != ready[0];
    },
    3
  );
  // The three running when the first failed, and no more.
  assert.deepEqual(started, ready.slice(0, 3));
  // The failed one is first: everything before it succeeded.
  assert.equal(unfinished[0], ready[0]);
  assert.equal(unfinished.length, ready.length - 2);
});

test("tells a clash between two builds from a failure of its own", () => {
  assert.ok(
    conflicted(
      "ERROR: (gcloud.run.services.add-iam-policy-binding) ABORTED: There were concurrent policy changes. Please retry"
    )
  );
  assert.ok(
    conflicted(
      "ERROR: (gcloud.pubsub.subscriptions.update) ABORTED: The request raced with another user request. Please try again."
    )
  );
  assert.ok(!conflicted("AssertionError: expected 500 to equal 202"));
});

test("leaves out a named procedure and whatever calls it", () => {
  const { procedures } = plan(REPO, "development");
  const dirs = (set) => [...set].map((p) => p.dir);
  // Nothing calls the SMS command.
  const sms = "services/comms/domains/sms/commands/send";
  assert.deepEqual(dirs(leftOut(procedures, [sms])), [sms]);
  // The email command runs on events of the challenge store, and reads them
  // from it. The challenge command no longer calls the email command.
  const email = "services/comms/domains/email/commands/send-auth-code";
  assert.deepEqual(dirs(leftOut(procedures, [email])), [email]);
  const out = dirs(leftOut(procedures, ["services/core/domains/challenge/event_store"]));
  assert.ok(out.includes(email));
  assert.deepEqual(dirs(leftOut(procedures, [])), []);
});

test("refuses what it does not take, so a mistyped flag deploys nothing", () => {
  assert.throws(() => flags(["--help"]), /does not take --help/);
  assert.deepEqual(flags(["--dry-run", "--only", "a", "--only", "b"]), {
    "--dry-run": [],
    "--only": ["a", "b"],
  });
  // A flag left without its value would otherwise deploy everything.
  assert.throws(() => flags(["--only"]), /--only takes a value/);
  assert.throws(() => flags(["--jobs", "--plan"]), /--jobs takes a value/);
});

test("deploys only the procedures named, in deploy order", () => {
  const procedures = ["a", "b", "c", "d"].map((dir) => ({ dir }));
  const dirs = (list) => list.map((p) => p.dir);
  assert.deepEqual(dirs(chosen(procedures, { only: ["c", "a"], start: 0 })), [
    "a",
    "c",
  ]);
  assert.deepEqual(dirs(chosen(procedures, { only: [], start: 2 })), [
    "c",
    "d",
  ]);
});

test("a grouped view store waits for the fact it asks for groups", () => {
  const groups = {
    dir: "g",
    config: {
      procedure: "fact",
      name: "groups",
      domain: "principal",
      service: "core",
    },
  };
  const scenes = {
    dir: "a",
    config: { procedure: "view-store", name: "scenes", group: true },
  };
  assert.deepEqual(
    order([scenes, groups]).map((p) => p.dir),
    ["g", "a"]
  );
  assert.deepEqual(scenes.calls, [groups]);
});
