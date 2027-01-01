// Offline gate verifying that every procedure's package-lock.json matches the pinned
// CLI release locks and covers all direct dependencies declared in blossm.yaml
// and the release's base manifest. Zero network calls.
// Usage: node tools/check_locks.mjs [--all]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import {
  releaseGap,
  unlocked,
} from "@blossm/merge-cli-template/src/build_release.js";
import { storeKind } from "@blossm/merge-cli-template/src/deployment_config.js";
import { loadProcedures } from "./check_wiring.mjs";
import { report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
export const KNOWN = {
  "lock-missing-dep services/comms/domains/sms/commands/send @blossm/phone-number@*,@blossm/gcp-secret@*,@blossm/twilio-sms@*,@blossm/uuid@*,chai@^5.2.0,mocha@^11.6.0,sinon@^21.0.0,sinon-chai@^4.0.0":
    "Intentionally undeployed SMS command with wildcard dependencies and no package-lock.json; see README.md.",
};

const CLI_DIR = {
  command: "command",
  fact: "fact",
  "event-store": "event_store",
  projection: "projection",
  job: "job",
  "view-composite": "view_composite",
  "view-store": "view_store",
  "command-gateway": "command_gateway",
  "fact-gateway": "fact_gateway",
  "view-gateway": "view_gateway",
};

export const check = (root) => {
  const findings = [];
  const add = (kind, p, id, message) =>
    findings.push({ key: `${kind} ${p} ${id}`, path: p, message });

  const app = fs.existsSync(path.join(root, "config.yaml"))
    ? parse(fs.readFileSync(path.join(root, "config.yaml"), "utf8"))
    : {};
  const cliSrc = path.join(root, "node_modules/@blossm/cli/src");
  const releaseDir = path.join(cliSrc, "build_release");
  const release = JSON.parse(
    fs.readFileSync(path.join(releaseDir, "release.json"), "utf8"),
  );

  const procedures = loadProcedures(root);
  let checkedOwnLocks = 0;

  for (const p of procedures) {
    if (p.error || !p.config?.procedure) continue;
    const kind = p.config.procedure;
    const cliDir = CLI_DIR[kind];
    if (!cliDir) continue;

    const store = storeKind(app ?? {}, kind);
    const selected = release.locks[kind];
    const relLockPath =
      typeof selected == "string" ? selected : selected?.[store];
    if (!relLockPath) continue;
    const releaseLock = path.join(releaseDir, relLockPath);

    const overlay = path.join(cliSrc, cliDir, store ?? "", "deploy/src");
    const baseDir = fs.existsSync(overlay)
      ? overlay
      : path.join(cliSrc, cliDir, "deploy/src");
    const base = JSON.parse(
      fs.readFileSync(path.join(baseDir, "base_config.json"), "utf8"),
    );

    const dependencies = {
      ...base.dependencies,
      ...p.config.dependencies,
    };
    const devDependencies = {
      ...base.devDependencies,
      ...p.config.devDependencies,
    };
    // Match @blossm/merge-cli-template's packageManifest: a runtime dependency
    // is not also kept in devDependencies.
    for (const key in dependencies) {
      if (key in devDependencies) delete devDependencies[key];
    }
    const manifest = { dependencies, devDependencies };

    const ownLock = path.join(root, p.dir, "package-lock.json");
    const hasOwn = fs.existsSync(ownLock);
    const activeLock = hasOwn ? ownLock : releaseLock;

    if (hasOwn) {
      checkedOwnLocks++;
      const gap = releaseGap(ownLock, releaseLock);
      if (gap) {
        add(
          "lock-release-gap",
          p.dir,
          "package-lock.json",
          `package-lock.json ${gap}. Run blossm lock in ${p.dir}.`,
        );
      }
    }

    const missing = unlocked(manifest, activeLock);
    if (missing.length) {
      add(
        "lock-missing-dep",
        p.dir,
        missing.join(","),
        `${hasOwn ? "package-lock.json" : "release lock"} has no entry for ${missing.join(", ")}. Run blossm lock in ${p.dir}.`,
      );
    }
  }

  return {
    findings,
    notes: [
      `${procedures.length} procedures checked (${checkedOwnLocks} procedure package-lock.json files verified against release ${release.cliVersion})`,
    ],
  };
};

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
) {
  const { findings, notes } = check(REPO);
  process.exit(report({ name: "check-locks", findings, known: KNOWN, notes }));
}
