import test from "node:test";
import assert from "node:assert/strict";
import { shown } from "../e2e/run.mjs";

test("a failed step prints no secret or token of the answer", () => {
  const out = shown({
    root: "some-root",
    secret: "some-secret",
    nested: { accessToken: "some-token", message: "kept" },
  });
  assert.ok(!out.includes("some-secret") && !out.includes("some-token"));
  assert.ok(out.includes("some-root") && out.includes("kept"));
});
