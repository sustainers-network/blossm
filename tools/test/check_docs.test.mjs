import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { check, pinFindings, slug } from "../check_docs.mjs";

const fixture = fileURLToPath(new URL("fixtures/docs", import.meta.url));

test("reports each broken link, anchor, excerpt marker and pin in the fixture", () => {
  const { findings, notes } = check(fixture);
  assert.deepEqual(findings.map((f) => f.key).sort(), [
    "excerpt-end one-block docs/guide.md",
    "excerpt-id Bad_Id docs/guide.md",
    // A marker with text before it, and two on one line.
    "excerpt-line Text then <!-- owner-excerpt:start embedded --> docs/guide.md",
    "excerpt-line <!-- owner-excerpt:start a --><!-- owner-excerpt:end a --> docs/guide.md",
    // A marker in fenced code, and comments shaped like markers that are not.
    "excerpt-fenced fenced docs/guide.md",
    "excerpt-line <!-- owner-excerpt core-legacy --> docs/guide.md",
    "excerpt-line <!-- owner-excerpt:begin wrong-side --> docs/guide.md",
    // A list item over a rule is no Setext heading.
    "missing-anchor #a-list-item-not-a-title docs/guide.md",
    // Reference definitions are checked like inline links.
    "missing-file missing-by-reference.md docs/guide.md",
    "missing-anchor #nowhere-by-reference docs/guide.md",
    "excerpt-nested inner docs/guide.md",
    "excerpt-open left-open docs/guide.md",
    "excerpt-twice one-block docs/guide.md",
    "missing-anchor #nowhere docs/guide.md",
    "missing-anchor docs/guide.md#not-a-heading README.md",
    "missing-file docs/gone.md README.md",
    "pin-stated 1.0.1 README.md",
    "pin-unstated docs/DEVELOPMENT_SETUP.md",
    // Concrete IAM identities, in fenced code too; placeholders pass.
    "identity 63 docs/guide.md",
    "identity 64 docs/guide.md",
  ].sort());
  // Code, fenced or inline, and other sites are not read as links.
  assert.deepEqual(notes, ["14 relative links and 2 owner-excerpt blocks in 2 Markdown files"]);
});

test("anchors are GitHub's slugs", () => {
  assert.equal(slug("Registering another network's node"), "registering-another-networks-node");
  assert.equal(slug("2. Password secret"), "2-password-secret");
  assert.equal(slug("The cache, and the network services reach it over"), "the-cache-and-the-network-services-reach-it-over");
  assert.equal(slug("`blossm.yaml` [comments](x.md)"), "blossmyaml-comments");
  assert.equal(slug("Historical: setup by hand, 2026-11"), "historical-setup-by-hand-2026-11");
});

test("the pin is checked whatever the docs say, and must agree everywhere", () => {
  const manifest = JSON.stringify({ dependencies: { "@blossm/cli": "1.0.0" } });
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      "": { dependencies: { "@blossm/cli": "1.0.0" } },
      "node_modules/@blossm/cli": { version: "1.0.0" },
    },
  });
  const said = "`package.json` pins `@blossm/cli` to exactly `1.0.0`.";
  const docs = { "README.md": said, "docs/DEVELOPMENT_SETUP.md": said };
  const keys = (given) => pinFindings({ manifest, lock, docs, ...given }).map((f) => f.key);
  assert.deepEqual(keys({}), []);
  // The sentence is gone from one file that must say it.
  assert.deepEqual(keys({ docs: { ...docs, "README.md": "No pin here." } }), ["pin-unstated README.md"]);
  // Reworded, it is not the statement.
  assert.deepEqual(keys({ docs: { ...docs, "docs/DEVELOPMENT_SETUP.md": "The CLI is pinned at `1.0.0`." } }), [
    "pin-unstated docs/DEVELOPMENT_SETUP.md",
  ]);
  // The lock alone disagrees, while every sentence matches the manifest.
  assert.deepEqual(
    keys({
      lock: JSON.stringify({
        lockfileVersion: 3,
        packages: { "node_modules/@blossm/cli": { version: "1.0.1" } },
      }),
    }),
    ["pin-lock package-lock.json"],
  );
  assert.deepEqual(keys({ lock: undefined }), ["pin-lock package-lock.json"]);
  // Another file that states a pin is held to it too.
  assert.deepEqual(keys({ docs: { ...docs, "docs/x.md": "pins `@blossm/cli` to exactly `0.9.0`" } }), ["pin-stated 0.9.0 docs/x.md"]);
  // No exact pin in the manifest.
  assert.deepEqual(pinFindings({ manifest: JSON.stringify({ dependencies: { "@blossm/cli": "^1.0.0" } }), lock, docs }).map((f) => f.key), [
    "pin-manifest package.json",
  ]);
});
