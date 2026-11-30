import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { blockers, order, plan, serviceName } from "../deploy_all.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));

test("names services as the deployed ones are named", () => {
  // The five live services, from docs/SESSION_START_DEPLOYMENT.md.
  const { procedures } = plan(REPO, "development");
  const name = (dir) => procedures.find((p) => p.dir == dir).service;
  assert.equal(name("facts/public_key"), "us-east1-fact-public-key-1401377252");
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
  assert(existsSync(fileURLToPath(new URL("fixtures/config.yaml", import.meta.url))));
});
