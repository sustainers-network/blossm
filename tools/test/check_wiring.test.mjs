import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, emittedEvents } from "../check_wiring.mjs";
import { OUT_OF_SCOPE, report } from "../gate.mjs";

const fixture = fileURLToPath(new URL("fixtures/wiring", import.meta.url));
const d = "services/s/domains/d";

test("reports one finding per mismatch in the fixture tree", () => {
  const { findings, notes } = check(fixture);
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    `action-without-handler ${d}/event_store unhandled`,
    `emit-to-missing-store ${d}/commands/ok declared->s.missing`,
    `emit-undeclared ${d}/commands/ok undeclared->s.d`,
    `handler-undeclared ${d}/event_store not-declared`,
    "missing-file noproc blossm.yaml:procedure",
    `missing-file ${d}/commands/nomain main.js`,
    "missing-file services/wallet/domains/w/commands/x main.js",
    `no-runtime-identity ${d}/commands/nomain blossm.yaml`,
    `payload-field-not-in-schema ${d}/commands/ok declared.dropped->s.d`,
    `route-without-procedure ${d}/command_gateway command:ghost`,
    "runtime-identity-too-long services/wallet/domains/w/commands/x development:a-name-longer-than-thirty-characters",
    `shared-runtime-identity ${d}/event_store development:ok`,
    `undeclared-import ${d}/commands/ok main.js:dev-only-package`,
    `undeclared-import ${d}/commands/ok main.js:undeclared-package`,
    "yaml-parse broken blossm.yaml",
  ]);
  assert.match(notes.join("\n"), /^2 emitted events skipped/m);
});

test("only findings that are neither known nor out of scope fail", () => {
  const finding = (path) => ({ key: path, path, message: path });
  const scoped = finding(`${OUT_OF_SCOPE[0]}x/`);
  const known = finding("services/core/known/");
  const run = (findings) =>
    report({ name: "test", findings, known: { [known.key]: "reason" } });
  assert.equal(run([scoped, known]), 0);
  assert.equal(run([scoped, known, finding("services/core/new/")]), 1);
  assert.equal(run([{ ...scoped, everywhere: true }]), 1);
});

test("a runtime identity is checked out of scope too", () => {
  const marked = check(fixture)
    .findings.filter((f) => f.everywhere)
    .map((f) => f.key.split(" ")[0]);
  assert.deepEqual(marked.sort(), [
    "no-runtime-identity",
    "runtime-identity-too-long",
    "shared-runtime-identity",
  ]);
});

test("config.yaml names no runtime identity for every procedure", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wiring-"));
  const keys = (gcp) => {
    fs.writeFileSync(
      path.join(root, "config.yaml"),
      JSON.stringify({ vendors: { cloud: { gcp } } })
    );
    return check(root).findings.map((f) => f.key);
  };
  try {
    assert.deepEqual(keys({ projects: { development: "p" } }), []);
    assert.deepEqual(keys({ runtimeServiceAccounts: null }), [
      "shared-runtime-identity config.yaml",
    ]);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
});

test("taking an event apart is not emitting one", () => {
  const { events, skipped } = emittedEvents(
    [
      "const used = ({ action, payload }, state) => payload.id != state.id;",
      "const { action, root } = event;",
      'export default () => ({ events: [{ action: "make", root: "r" }, { action, payload }] });',
    ].join("\n"),
    { domain: "d", service: "s" }
  );
  assert.deepEqual(
    events.map((e) => e.action),
    ["make"]
  );
  // The one event whose action is a variable, and neither pattern above.
  assert.equal(skipped, 1);
});
