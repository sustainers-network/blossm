import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check } from "../check_comments.mjs";

const fixture = fileURLToPath(new URL("fixtures/comments", import.meta.url));
const d = "services/s/domains/d";

test("reports each place in the fixture tree with no comment above it", () => {
  const { findings, notes } = check(fixture);
  const bare = `no-comment ${d}/commands/bare/blossm.yaml`;
  const store = `no-comment ${d}/event_store/blossm.yaml`;
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    // Setup. `payload` has a comment, but a blank line under it.
    `${bare} contexts`,
    `${bare} payload`,
    `${bare} testing`,
    // Members of `testing` and of `testing.validate`.
    `${bare} testing.steps`,
    `${bare} testing.store`,
    `${bare} testing.validate`,
    // Cases. The first of a list having a comment does not cover the second.
    `${bare} testing.normalize[0]`,
    `${bare} testing.steps[1]`,
    `${bare} testing.validate.bad[1]`,
    `${bare} testing.validate.ok`,
    `${bare} testing.validate.ok[0]`,
    // Entries: a stand-in, an event a step writes first, a route, a sort.
    `${bare} testing.dependencies[1]`,
    `${bare} testing.steps[0].pre[1]`,
    `no-comment ${d}/command_gateway/blossm.yaml commands[1]`,
    `no-comment ${d}/command_gateway/blossm.yaml facts[0]`,
    `no-comment ${d}/command_gateway/blossm.yaml facts[1]`,
    "no-comment views/stores/v/view_store/blossm.yaml testing.sorts[1]",
    "no-comment views/stores/v/view_store/blossm.yaml testing.sorts[2]",
    `${store} schema`,
    `${store} testing.examples[1]`,
    `${store} testing.handlers[0].examples[1]`,
  ].sort());
  // commands/ok has nothing to report. The wallet and sms commands are not
  // covered, so they are not looked at.
  assert.match(notes[0], / in 5 blossm.yaml files$/);
});

test("the repository's covered blossm.yaml files are commented", () => {
  const { findings } = check(fileURLToPath(new URL("../..", import.meta.url)));
  assert.deepEqual(findings, []);
});
