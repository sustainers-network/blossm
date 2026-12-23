// Fails when docs/CORE_AUTH_BEHAVIOUR.md, the procedures and the RISKS.md
// files disagree: a procedure or gateway route with no row or with two, a row
// for something that does not exist or under another id than its procedure's,
// a route on the row of another procedure, a route to another network that is
// not listed below, a row with a part missing, a named test that is not a test
// file, a risks section that no row names or that a row names and is not
// there.
// Usage: node tools/check_behaviour.mjs [--all]
//
// It checks that every behaviour has a row and that what the row points at
// exists. Whether a row or a risk says what the code does is for review.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadProcedures } from "./check_wiring.mjs";
import { OUT_OF_SCOPE, report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
export const DOC = "docs/CORE_AUTH_BEHAVIOUR.md";

// Not part of the core auth network, so no rows are asked for these.
export const NOT_COVERED = [...OUT_OF_SCOPE, "services/comms/domains/sms/"];

// Routes a gateway here serves by passing them to a procedure of another
// network, which is that network's to describe. Keyed `<gateway>#<route>`,
// with the reason. Every other route needs a row here, `network` or not: the
// gateway serves the public path either way.
const EXTERNAL_ROUTES = {};

// What a row may name as a test: an end-to-end scenario, a file under its own
// procedure's test directory, or its own procedure's blossm.yaml, whose
// `testing` cases the build runs. Anything else is refused.
const SCENARIOS = /^tools\/e2e\/scenarios\/[^/]+\.mjs$/;
const isTestOf = (dir, named) =>
  SCENARIOS.test(named) ||
  named == `${dir}/blossm.yaml` ||
  (named.startsWith(`${dir}/test/`) && /\.m?js$/.test(named));

// The members of a blossm.yaml's `testing` that the build of each kind of
// procedure runs as cases, read from the base tests of @blossm/cli 0.0.1990
// (src/<kind>/deploy/src/base_test). One of them has to hold a case.
const CASES = {
  command: ["steps", "normalize", "validate.ok", "validate.bad"],
  fact: ["steps"],
  "event-store": ["examples", "handlers"],
  projection: ["handlers", "steps"],
  "view-store": ["examples"],
};

// A gateway has no row of its own: each of its routes is named by the row of
// the procedure behind it. Per gateway kind: its list of routes and the kinds
// of procedure a route can be to.
const ROUTE_LISTS = {
  "command-gateway": ["commands", ["command"]],
  "fact-gateway": ["facts", ["fact"]],
  "view-gateway": ["views", ["view-store", "view-composite"]],
};

// A row's id says what it is a row of: the kind, then whichever of service,
// domain, context and name the procedure has.
const LETTERS = {
  command: "C",
  fact: "F",
  "event-store": "S",
  projection: "P",
  "view-store": "V",
  "view-composite": "V",
};
export const idFor = ({ procedure, service, domain, context, name }) =>
  [LETTERS[procedure] || procedure, service, domain, context, name]
    .filter(Boolean)
    .join(".");

const same = (a, b) => (a ?? null) === (b ?? null);

const walkFor = (dir, name, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", "tools", "tasks"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkFor(p, name, out);
    else if (e.name === name) out.push(p);
  }
  return out;
};

// A risks file's sections, or the file as one when it has none.
const sections = (text) => {
  const found = [...text.matchAll(/^## +(.*\S)\s*$/gm)].map((m) => m[1]);
  return found.length ? found : [""];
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

export const check = (
  root,
  { doc = DOC, external = EXTERNAL_ROUTES } = {}
) => {
  const findings = [];
  const add = (code, detail, message) =>
    findings.push({ key: `${code} ${detail}`, path: doc, message });

  const all = loadProcedures(root);
  const procedures = all.filter(
    (p) => !NOT_COVERED.some((prefix) => `${p.dir}/`.startsWith(prefix))
  );
  const owned = new Map();
  for (const p of procedures)
    if (!ROUTE_LISTS[p.config.procedure]) owned.set(p.dir, p.config);
  // Each route with the directory of the one procedure it is to. A route
  // served in the gateway's own process (`local`) or passed to a network
  // (`network`) is still a public route of this gateway.
  const routes = new Map();
  const passedOn = new Set();
  for (const g of procedures) {
    const [list, kinds] = ROUTE_LISTS[g.config.procedure] || [];
    for (const route of (list && g.config[list]) || []) {
      const to = [...owned].find(
        ([, c]) =>
          (route.procedure ? [route.procedure] : kinds).includes(c.procedure) &&
          c.name === route.name &&
          (list == "views"
            ? same(c.context, g.config.context)
            : same(c.domain, g.config.domain) &&
              same(c.service, route.service || g.config.service))
      );
      const key = `${g.dir}#${route.name}`;
      // To a procedure that is not here: only if it is listed as such.
      if (!to && route.network) {
        passedOn.add(key);
        if (!(key in external))
          add(
            "external-route-not-listed",
            key,
            `the route ${key} is passed to ${route.network} and has no procedure here: give it a row, or list it in EXTERNAL_ROUTES with the reason`
          );
        continue;
      }
      // A local route served directly in the gateway process with no separate
      // procedure directory is owned by the gateway itself.
      if (!to && route.local) {
        owned.set(g.dir, g.config);
        routes.set(key, g.dir);
        continue;
      }
      routes.set(key, to && to[0]);
    }
  }
  for (const key of Object.keys(external))
    if (!passedOn.has(key))
      add(
        "external-route-gone",
        key,
        `EXTERNAL_ROUTES lists ${key}, which is not a route passed to another network`
      );

  // The sections of every risks file here, each to be named by some row.
  const risks = new Map();
  for (const found of walkFor(root, "RISKS.md")) {
    const relative = path.relative(root, found);
    if (!NOT_COVERED.some((prefix) => relative.startsWith(prefix)))
      risks.set(relative, sections(fs.readFileSync(found, "utf8")));
  }
  const risksNamed = new Set();

  // A file of this repository, named from its root and no other way.
  const isFile = (named) => {
    const full = path.join(root, named);
    return (
      !path.isAbsolute(named) &&
      !named.split("/").some((step) => !step || step == "." || step == "..") &&
      fs.existsSync(full) &&
      fs.statSync(full).isFile()
    );
  };
  // A blossm.yaml is a test only for the cases its `testing` holds, which the
  // procedure's build runs. The rest of `testing`, such as the stand-ins it
  // lists under `dependencies`, runs nothing.
  const hasTests = (named) => {
    if (path.basename(named) != "blossm.yaml") return true;
    const procedure = all.find((p) => p.dir == (path.dirname(named) || "."));
    const { testing, procedure: kind } = (procedure && procedure.config) || {};
    return (CASES[kind] || []).some((member) => {
      const cases = member
        .split(".")
        .reduce((held, step) => (held ? held[step] : undefined), testing);
      if (!Array.isArray(cases)) return false;
      // A handler runs only the examples inside it.
      return member == "handlers"
        ? cases.some((h) => Array.isArray(h?.examples) && h.examples.length > 0)
        : cases.length > 0;
    });
  };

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
      if (id != idFor(config))
        add(
          "row-id-not-its-procedure",
          `${id} ${idFor(config)}`,
          `${id}: the row of ${dir} is called ${idFor(config)}`
        );
    }

    for (const route of quoted(parts.Route)) {
      if (!routes.has(route))
        add(
          "row-without-route",
          `${id} ${route}`,
          `${id}: names the route ${route}, which no gateway has`
        );
      else if (config && routes.get(route) != dir)
        add(
          "route-of-another-procedure",
          `${id} ${route}`,
          `${id}: the route ${route} is to ${
            routes.get(route) || "no procedure here"
          }, not to this row's`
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
    for (const named of tests)
      if (!isFile(named))
        add(
          "file-not-found",
          `${id} ${named}`,
          `${id}: names ${named}, which is not a file of this repository`
        );
      else if (!isTestOf(dir, named))
        add(
          "not-a-test",
          `${id} ${named}`,
          `${id}: names ${named} as a test, which is neither an e2e scenario nor its own procedure's test file or blossm.yaml`
        );
      else if (!hasTests(named))
        add(
          "test-without-cases",
          `${id} ${named}`,
          `${id}: names ${named} as a test, and its \`testing\` holds no case`
        );

    // Risks are named as `file` (Section, Section), or the file alone when it
    // has no sections. A row with none says so in words.
    for (const [, named, listed] of (parts.Risks || "").matchAll(
      /`([^`]+)`(?:\s*\(([^)]*)\))?/g
    )) {
      if (!risks.has(named)) {
        add(
          "file-not-found",
          `${id} ${named}`,
          `${id}: names ${named}, which is not a risks file of this repository`
        );
        continue;
      }
      const wanted = listed ? listed.split(",").map((s) => s.trim()) : [""];
      for (const section of wanted)
        if (!risks.get(named).includes(section))
          add(
            "risk-not-found",
            `${id} ${named} ${section}`,
            `${id}: names ${
              section ? `the section "${section}" of ${named}` : `${named} whole`
            }, which ${section ? "it does not have" : "has sections to name"}`
          );
        else risksNamed.add(`${named} ${section}`);
    }
  }

  for (const [named, found] of risks)
    for (const section of found)
      if (!risksNamed.has(`${named} ${section}`))
        add(
          "risk-without-row",
          `${named} ${section}`.trim(),
          `${section ? `the section "${section}" of ${named}` : named} is named by no row`
        );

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
