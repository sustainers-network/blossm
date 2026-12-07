// Fails when a covered blossm.yaml has setup or a test with no comment on the
// line directly above it. A comment is asked for above:
//   - every top-level key, except the ones in EXEMPT;
//   - every route of a gateway: each entry of `commands`, `facts` or `views`;
//   - every member of `testing`, and every member of `testing.validate`;
//   - every entry of `testing.dependencies`;
//   - every test case: each entry of `testing.steps`, `testing.normalize`,
//     `testing.validate.ok`, `testing.validate.bad`, `testing.examples`,
//     `testing.sorts` and of the `examples` of each entry of
//     `testing.handlers`;
//   - every event a step writes first: each entry of its `pre`.
// Covered are the files check-behaviour covers: not wallet, jb, shop or sms.
// Usage: node tools/check_comments.mjs
//
// It checks that a comment line is there. Whether the comment is true, or says
// anything, is for review.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { LineCounter, isMap, isSeq, parseDocument } from "yaml";
import { NOT_COVERED } from "./check_behaviour.mjs";
import { loadProcedures } from "./check_wiring.mjs";
import { report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// Top-level keys that say which procedure this is, or list packages. A
// package pin that has a reason gets a comment, but none is asked for.
const EXEMPT = [
  "name",
  "domain",
  "service",
  "procedure",
  "dependencies",
  "devDependencies",
];

// A gateway's lists of routes.
const ROUTE_LISTS = ["commands", "facts", "views"];

// Where the test cases of a `testing` block are, and the procedures the build
// starts for them.
const CASE_LISTS = [
  ["dependencies"],
  ["sorts"],
  ["steps"],
  ["normalize"],
  ["validate", "ok"],
  ["validate", "bad"],
  ["examples"],
];

// The places in one blossm.yaml that need a comment, as [path, node].
export const places = (doc) => {
  const out = [];
  const members = (map, prefix, skip = []) => {
    if (!isMap(map)) return;
    for (const { key } of map.items)
      if (!skip.includes(key.value)) out.push([`${prefix}${key.value}`, key]);
  };
  const entries = (seq, prefix) => {
    if (!isSeq(seq)) return;
    seq.items.forEach((item, i) => out.push([`${prefix}[${i}]`, item]));
  };
  members(doc.contents, "", EXEMPT);
  for (const list of ROUTE_LISTS) entries(doc.get(list), list);
  const testing = doc.get("testing");
  if (!isMap(testing)) return out;
  members(testing, "testing.");
  members(testing.get("validate"), "testing.validate.");
  for (const list of CASE_LISTS)
    entries(testing.getIn(list), `testing.${list.join(".")}`);
  const steps = testing.get("steps");
  if (isSeq(steps))
    steps.items.forEach((step, i) =>
      entries(isMap(step) && step.get("pre"), `testing.steps[${i}].pre`)
    );
  const handlers = testing.get("handlers");
  if (isSeq(handlers))
    handlers.items.forEach((handler, i) =>
      entries(
        isMap(handler) && handler.get("examples"),
        `testing.handlers[${i}].examples`
      )
    );
  return out;
};

export const check = (root) => {
  const findings = [];
  let checked = 0;
  let commented = 0;
  for (const { dir, error } of loadProcedures(root)) {
    const file = path.join(dir, "blossm.yaml");
    // check-wiring reports a file that does not parse.
    if (error || NOT_COVERED.some((prefix) => file.startsWith(prefix)))
      continue;
    checked++;
    const text = fs.readFileSync(path.join(root, file), "utf8");
    const lines = text.split("\n");
    const lineCounter = new LineCounter();
    const doc = parseDocument(text, { lineCounter });
    // One comment serves one place: entries written on one line, as in
    // `[{ a: 1 }, { b: 2 }]`, would otherwise all pass on the list's comment.
    const taken = new Set();
    for (const [where, node] of places(doc)) {
      const { line } = lineCounter.linePos(node.range[0]);
      const own = !taken.has(line);
      taken.add(line);
      if (own && (lines[line - 2] || "").trim().startsWith("#")) commented++;
      else
        findings.push({
          key: `no-comment ${file} ${where}`,
          path: file,
          message: `${file}:${line} \`${where}\` has no comment on the line above it`,
        });
    }
  }
  return {
    findings,
    notes: [`${commented} commented places in ${checked} blossm.yaml files`],
  };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(report({ name: "check-comments", ...check(REPO) }));
