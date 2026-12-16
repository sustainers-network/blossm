import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, slug } from "../check_docs.mjs";

const fixture = fileURLToPath(new URL("fixtures/docs", import.meta.url));

test("reports each broken link, anchor, excerpt marker and pin in the fixture", () => {
  const { findings, notes } = check(fixture);
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    "excerpt-end one.block docs/guide.md",
    "excerpt-id Bad_Id docs/guide.md",
    "excerpt-nested inner docs/guide.md",
    "excerpt-open left-open docs/guide.md",
    "excerpt-twice one.block docs/guide.md",
    "missing-anchor #nowhere docs/guide.md",
    "missing-anchor docs/guide.md#not-a-heading README.md",
    "missing-file docs/gone.md README.md",
    "pin README.md",
  ].sort());
  // Code, fenced or inline, and other sites are not read as links.
  assert.deepEqual(notes, ["8 relative links and 2 owner-excerpt blocks in 2 Markdown files"]);
});

test("anchors are GitHub's slugs", () => {
  assert.equal(slug("Registering another network's node"), "registering-another-networks-node");
  assert.equal(slug("2. Password secret"), "2-password-secret");
  assert.equal(slug("The cache, and the network services reach it over"), "the-cache-and-the-network-services-reach-it-over");
  assert.equal(slug("`blossm.yaml` [comments](x.md)"), "blossmyaml-comments");
  assert.equal(slug("Historical: setup by hand, 2026-11"), "historical-setup-by-hand-2026-11");
});
