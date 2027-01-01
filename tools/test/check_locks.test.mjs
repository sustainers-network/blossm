import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { check, KNOWN } from "../check_locks.mjs";
import { OUT_OF_SCOPE } from "../gate.mjs";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const inScopeUnknown = (f) =>
  !OUT_OF_SCOPE.some((prefix) => f.path.startsWith(prefix)) && !(f.key in KNOWN);

test("check-locks passes across all in-scope procedures in this repository", () => {
  const { findings } = check(REPO);
  assert.deepEqual(findings.filter(inScopeUnknown), []);
});

test("check-locks flags a procedure whose blossm.yaml adds an unlocked dependency", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dia-check-locks-"));
  try {
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(dir, "node_modules"),
    );
    fs.copyFileSync(path.join(REPO, "config.yaml"), path.join(dir, "config.yaml"));
    const procDir = path.join(dir, "services/core/domains/demo/commands/ping");
    fs.mkdirSync(procDir, { recursive: true });
    fs.writeFileSync(
      path.join(procDir, "blossm.yaml"),
      'procedure: command\nname: ping\ndomain: demo\nservice: core\ndependencies:\n  "not-in-release-pkg": "1.2.3"\n',
    );
    const { findings } = check(dir);
    assert.equal(findings.length, 1);
    assert.match(findings[0].key, /^lock-missing-dep /);
    assert.match(findings[0].message, /not-in-release-pkg@1\.2\.3/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("check-locks flags a procedure package-lock.json that drops a release lock entry", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dia-check-locks-gap-"));
  try {
    fs.symlinkSync(
      path.join(REPO, "node_modules"),
      path.join(dir, "node_modules"),
    );
    fs.copyFileSync(path.join(REPO, "config.yaml"), path.join(dir, "config.yaml"));
    const procDir = path.join(dir, "services/core/domains/demo/commands/ping");
    fs.mkdirSync(procDir, { recursive: true });
    fs.writeFileSync(
      path.join(procDir, "blossm.yaml"),
      "procedure: command\nname: ping\ndomain: demo\nservice: core\n",
    );
    fs.writeFileSync(
      path.join(procDir, "package-lock.json"),
      JSON.stringify({ name: "app", lockfileVersion: 3, requires: true, packages: { "": { name: "app" } } }),
    );
    const { findings } = check(dir);
    assert.ok(findings.some((f) => f.key.startsWith("lock-release-gap ")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
