import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, parseRows } from "../check_behaviour.mjs";

const fixture = fileURLToPath(new URL("fixtures/behaviour", import.meta.url));
const d = "services/s/domains/d";

test("reports one finding per mismatch in the fixture tree", () => {
  const { findings, notes } = check(fixture);
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    `file-not-found C.ghost ${d}/commands/ghost/test/unit/main.js`,
    "file-not-found C.twice services/s/RISKS.md",
    `procedure-in-two-rows ${d}/commands/twice`,
    `procedure-without-row ${d}/commands/norow`,
    `route-in-two-rows ${d}/command_gateway#twice`,
    `route-of-another-procedure C.thin ${d}/command_gateway#ok`,
    `route-without-row ${d}/command_gateway#unlisted`,
    "row-id-twice C.twice",
    "row-missing-part C.thin Concurrency",
    "row-missing-part C.thin Events",
    "row-missing-part C.thin Idempotency",
    "row-missing-part C.thin Preconditions",
    "row-missing-part C.thin Timing",
    "row-missing-part F.f Failure",
    `row-without-procedure C.ghost ${d}/commands/ghost`,
    `row-without-route C.ghost ${d}/command_gateway#ghost`,
    "tests-not-named C.thin",
  ]);
  // The wallet and SMS procedures have no rows and are not asked for any.
  assert.match(notes.join("\n"), /^6 rows for 5 procedures and 3 gateway routes$/m);
  assert.match(notes.join("\n"), /^4 rows have no test at all/m);
});

test("a tree with no document fails", () => {
  const { findings } = check(fixture, { doc: "docs/NONE.md" });
  assert.deepEqual(
    findings.map((f) => f.key),
    ["no-document docs/NONE.md"]
  );
});

test("a part runs on until the next part or heading", () => {
  const [row, next] = parseRows(
    "intro\n### A\n- Result: 202,\n  then more\n\n- Tests: `x/y.js`\n## Section\n- Stray: no\n### B\n"
  );
  assert.deepEqual(row, {
    id: "A",
    parts: { Result: "202, then more", Tests: "`x/y.js`" },
  });
  assert.deepEqual(next, { id: "B", parts: {} });
});
