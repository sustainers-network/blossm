import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, idFor, parseRows } from "../check_behaviour.mjs";

const fixture = fileURLToPath(new URL("fixtures/behaviour", import.meta.url));
const d = "services/s/domains/d";

test("reports one finding per mismatch in the fixture tree", () => {
  const { findings, notes } = check(fixture);
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    // A test or risks file has to be a file of the repository.
    "file-not-found C.s.d.thinn ../behaviour/views/RISKS.md",
    "file-not-found C.s.d.thinn not-a-test",
    "file-not-found C.s.d.thinn services/s",
    "file-not-found C.s.d.twice services/s/NONE.md",
    `procedure-in-two-rows ${d}/commands/twice`,
    `procedure-without-row ${d}/commands/norow`,
    "risk-not-found C.s.d.twice services/s/RISKS.md ",
    "risk-not-found C.s.d2.ok services/s/RISKS.md Gone",
    "risk-without-row services/s/RISKS.md Unnamed",
    `route-in-two-rows ${d}/command_gateway#twice`,
    // Two commands of one name in two domains, each with the other's route.
    `route-of-another-procedure C.s.d.ok ${d}2/command_gateway#ok`,
    `route-of-another-procedure C.s.d2.ok ${d}/command_gateway#ok`,
    // A route served in the gateway's own process still needs a row.
    `route-without-row ${d}/command_gateway#here`,
    `route-without-row ${d}/command_gateway#ok`,
    `route-without-row ${d}/command_gateway#unlisted`,
    `route-without-row ${d}2/command_gateway#ok`,
    // A fact under a command's id, and a misspelt name.
    "row-id-not-its-procedure C.s.d.f F.s.d.f",
    "row-id-not-its-procedure C.s.d.thinn C.s.d.thin",
    "row-id-twice C.s.d.twice",
    "row-missing-part C.s.d.f Failure",
    "row-missing-part C.s.d.thinn Concurrency",
    "row-missing-part C.s.d.thinn Events",
    "row-missing-part C.s.d.thinn Idempotency",
    "row-missing-part C.s.d.thinn Preconditions",
    "row-missing-part C.s.d.thinn Timing",
    `row-without-procedure C.s.d.ghost ${d}/commands/ghost`,
    `row-without-route C.s.d.ghost ${d}/command_gateway#ghost`,
    // A blossm.yaml with no case in its `testing` is no test.
    `test-without-cases S.s.d ${d}/event_store/blossm.yaml`,
    "tests-not-named C.s.d.here",
  ]);
  // The wallet and SMS procedures and the wallet's risks have no rows and
  // are not asked for any. Neither is the route passed to another network.
  assert.match(
    notes.join("\n"),
    /^9 rows for 8 procedures and 5 gateway routes$/m
  );
  assert.match(notes.join("\n"), /^5 rows have no test at all/m);
});

test("a row is called what its procedure is", () => {
  const id = (config) => idFor({ service: "s", domain: "d", ...config });
  assert.equal(id({ procedure: "command", name: "do-it" }), "C.s.d.do-it");
  assert.equal(id({ procedure: "event-store" }), "S.s.d");
  assert.equal(idFor({ procedure: "fact", name: "public-key" }), "F.public-key");
  assert.equal(
    idFor({ procedure: "view-store", context: "session", name: "sessions" }),
    "V.session.sessions"
  );
  assert.equal(idFor({ procedure: "projection", name: "scenes" }), "P.scenes");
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
