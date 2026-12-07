// Fails when docs/CORE_AUTH_BEHAVIOUR.md and the procedures disagree: a
// procedure or gateway route with no row or with two, a row for something
// that does not exist, a row with a part missing, or a named test file that
// is not there.
// Usage: node tools/check_behaviour.mjs [--all]
//
// It checks that every behaviour has a row and that the row's files exist.
// Whether a row says what the code does is for review.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadProcedures } from "./check_wiring.mjs";
import { OUT_OF_SCOPE, report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
export const DOC = "docs/CORE_AUTH_BEHAVIOUR.md";

// Not part of the core auth network, so no rows are asked for these.
const NOT_COVERED = [...OUT_OF_SCOPE, "services/comms/domains/sms/"];

// A gateway has no row of its own: each of its routes is named by the row of
// the procedure behind it.
const ROUTE_LISTS = {
  "command-gateway": "commands",
  "fact-gateway": "facts",
  "view-gateway": "views",
};

// What every row says, and what a command's row says besides.
const PARTS = [
  "Procedure",
  "Caller",
  "Input",
  "Result",
  "Failure",
  "Tests",
  "Assumed",
  "Risks",
];
const COMMAND_PARTS = [
  "Preconditions",
  "Events",
  "Timing",
  "Idempotency",
  "Concurrency",
];

// A row is a `### <id>` heading followed by `- Part: text` lines. A line that
// starts neither a part nor a heading continues the part above it.
export const parseRows = (text) => {
  const rows = [];
  let row;
  let part;
  for (const line of text.split("\n")) {
    const heading = line.match(/^(#+)\s+(.*\S)\s*$/);
    if (heading) {
      row = heading[1] == "###" ? { id: heading[2], parts: {} } : undefined;
      if (row) rows.push(row);
      part = undefined;
      continue;
    }
    if (!row) continue;
    const started = line.match(/^- ([A-Z][a-z]+):\s*(.*)$/);
    if (started) {
      part = started[1];
      row.parts[part] = started[2];
    } else if (part && line.trim()) row.parts[part] += ` ${line.trim()}`;
  }
  return rows;
};

const quoted = (text = "") => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]);

export const check = (root, { doc = DOC } = {}) => {
  const findings = [];
  const add = (code, detail, message) =>
    findings.push({ key: `${code} ${detail}`, path: doc, message });

  const procedures = loadProcedures(root).filter(
    (p) => !NOT_COVERED.some((prefix) => `${p.dir}/`.startsWith(prefix))
  );
  const owned = new Map();
  const routes = new Map();
  for (const p of procedures) {
    const list = ROUTE_LISTS[p.config.procedure];
    if (!list) owned.set(p.dir, p.config);
    else
      for (const route of p.config[list] || [])
        if (!route.network && !route.local)
          routes.set(`${p.dir}#${route.name}`, route.name);
  }

  const file = path.join(root, doc);
  if (!fs.existsSync(file)) {
    add("no-document", doc, `${doc} does not exist`);
    return { findings, notes: [] };
  }
  const rows = parseRows(fs.readFileSync(file, "utf8"));

  const rowsOf = new Map();
  const count = (key, id) => rowsOf.set(key, [...(rowsOf.get(key) || []), id]);
  const ids = new Set();
  const untested = [];
  const kinds = {};

  for (const { id, parts } of rows) {
    if (ids.has(id)) add("row-id-twice", id, `two rows are called ${id}`);
    ids.add(id);

    const [dir] = quoted(parts.Procedure);
    const config = owned.get(dir);
    if (!config)
      add(
        "row-without-procedure",
        `${id} ${dir}`,
        `${id}: names the procedure ${dir}, which does not exist here`
      );
    else {
      count(dir, id);
      kinds[config.procedure] = (kinds[config.procedure] || 0) + 1;
    }

    for (const route of quoted(parts.Route)) {
      if (!routes.has(route))
        add(
          "row-without-route",
          `${id} ${route}`,
          `${id}: names the route ${route}, which no gateway has`
        );
      else if (config && routes.get(route) != config.name)
        add(
          "route-of-another-procedure",
          `${id} ${route}`,
          `${id}: the route ${route} is not to this row's procedure, ${config.name}`
        );
      else count(route, id);
    }

    for (const part of [
      ...PARTS,
      ...(config && config.procedure == "command" ? COMMAND_PARTS : []),
    ])
      if (!parts[part])
        add("row-missing-part", `${id} ${part}`, `${id}: says no ${part}`);

    // A test is a file that exists, or the row says outright there is none.
    const tests = quoted(parts.Tests);
    if (parts.Tests && !tests.length && !/^ASSUMED\b/.test(parts.Tests))
      add(
        "tests-not-named",
        id,
        `${id}: Tests names no file and does not say ASSUMED`
      );
    if (parts.Tests && !tests.length) untested.push(id);
    for (const named of [...tests, ...quoted(parts.Risks)])
      if (named.includes("/") && !fs.existsSync(path.join(root, named)))
        add(
          "file-not-found",
          `${id} ${named}`,
          `${id}: names ${named}, which does not exist`
        );
  }

  for (const [key, what] of [
    ...[...owned.keys()].map((dir) => [dir, "procedure"]),
    ...[...routes.keys()].map((route) => [route, "route"]),
  ]) {
    const named = rowsOf.get(key) || [];
    if (!named.length)
      add(`${what}-without-row`, key, `the ${what} ${key} has no row`);
    if (named.length > 1)
      add(
        `${what}-in-two-rows`,
        key,
        `the ${what} ${key} has ${named.length} rows: ${named.join(", ")}`
      );
  }

  return {
    findings,
    notes: [
      `${rows.length} rows for ${owned.size} procedures and ${routes.size} gateway routes`,
      `by kind: ${Object.entries(kinds)
        .sort()
        .map(([kind, n]) => `${n} ${kind}`)
        .join(", ")}`,
      `${untested.length} rows have no test at all` +
        (untested.length ? `: ${untested.join(", ")}` : ""),
      `${
        rows.filter(({ parts }) => parts.Assumed && !/^none\b/i.test(parts.Assumed))
          .length
      } rows list behaviour that no test proves`,
    ],
  };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(report({ name: "check-behaviour", ...check(REPO) }));
