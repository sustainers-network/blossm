// The architecture site's data, made from what already defines the system:
// each procedure's blossm.yaml, the CLI's rule for who calls whom, the events a
// command's main.js emits, the behaviour document's rows and the source files
// themselves. Nothing here is a second statement of a rule: every edge names
// the file it was read from, and what the wiring and behaviour checks refuse
// is refused here too, by those checks.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parse } from "yaml";
import dagre from "@dagrejs/dagre";
import Prism from "prismjs";
import directCallees from "@blossm/merge-cli-template/src/direct_callees.js";
import eventRules, {
  checkCommandEvents,
} from "@blossm/merge-cli-template/src/event_rules.js";
import {
  check as checkWiring,
  emittedEvents,
  loadProcedures,
  readSource,
  SOURCE_FILES,
  stripComments,
  writesEvents,
} from "../check_wiring.mjs";
import { KINDS, same } from "../deploy_all.mjs";
import {
  check as checkBehaviour,
  DOC,
  idFor,
  parseRows,
} from "../check_behaviour.mjs";
import { OUT_OF_SCOPE } from "../gate.mjs";
import { unsafe } from "./safety.mjs";
import { GUIDE, readGuide } from "./guide.mjs";
import { JOURNEYS, readJourneys } from "./journeys.mjs";

export const SCHEMA_VERSION = 4;

// The end-to-end scenarios. Only the words of each step are read from them.
const SCENARIOS = "tools/e2e/scenarios";

// Per gateway kind: its list of routes and the kinds a route can be to.
const ROUTES = {
  "command-gateway": ["commands", ["command"]],
  "fact-gateway": ["facts", ["fact"]],
  "view-gateway": ["views", ["view-store", "view-composite"]],
};

// What config.yaml names that belongs to one deployment. Read only to keep
// it out of the page.
const DEPLOYMENT_KEYS = [
  "projects",
  "computeUrlIds",
  "dnsZone",
  "registries",
  "secretsBuckets",
  "rolesBuckets",
  "buildServiceAccounts",
];

// By code unit, so every computer puts things in the same order.
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const inScope = (dir) =>
  !OUT_OF_SCOPE.some((prefix) => `${dir}/`.startsWith(prefix));

// The part of the network a procedure is drawn in: its service and domain,
// its view context, or the network itself when it has neither.
const groupOf = ({ service, domain, context }) =>
  service && domain
    ? { id: `${service}/${domain}`, title: `${service} ${domain}` }
    : context
      ? { id: `views/${context}`, title: `${context} views` }
      : { id: "network", title: "network wide" };

// What kind of edge a callee the CLI's rule names is. A call is only called a
// read or a write where the framework's rule proves it.
const classify = (p, callee, routed) => {
  const kind = p.procedure;
  if (ROUTES[kind])
    return routed
      ? { type: "routes", label: "routes to" }
      : { type: "reads", label: "authorization check", quiet: true };
  if (callee.procedure == "event-store") {
    if (kind == "command")
      return callee.domain == p.domain && callee.service == p.service
        ? { type: "calls", label: "calls store" }
        : { type: "reads", label: "reads" };
    if (kind == "projection" || kind == "fact")
      return { type: "reads", label: "reads" };
  }
  if (kind == "projection" && callee.procedure == "view-store")
    return { type: "writes", label: "writes view" };
  if (
    callee.procedure == "fact" &&
    (kind == "projection" || kind == "view-store")
  )
    return { type: "reads", label: "reads" };
  return { type: "calls", label: "calls" };
};

// The names and types of a tested answer, with every value left out.
const shapeOf = (value) =>
  Array.isArray(value)
    ? value.length
      ? [shapeOf(value[0])]
      : []
    : value && typeof value == "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, shapeOf(value[key])])
        )
      : value === null
        ? "null"
        : typeof value;

// A procedure's own source: the files the generated service imports, and what
// those import from beside them. A file is shown only when git tracks it, it
// is a file and not a link, and it really is inside the procedure's
// directory. Anything else is a problem, never a file quietly left out.
const sourcePaths = (root, dir, tracked) => {
  const home = fs.realpathSync(path.join(root, dir));
  const files = [];
  const problems = [];
  const queue = SOURCE_FILES.filter((f) =>
    fs.existsSync(path.join(root, dir, f))
  );
  while (queue.length) {
    const file = queue.shift();
    if (files.includes(file)) continue;
    const relative = `${dir}/${file}`;
    const full = path.join(root, dir, file);
    if (!fs.lstatSync(full).isFile()) {
      problems.push(`${relative}: is a link or not a file, so it is not shown`);
      continue;
    }
    if (fs.realpathSync(full) != path.join(home, file)) {
      problems.push(`${relative}: is reached through a link out of its directory`);
      continue;
    }
    if (!tracked.has(relative)) {
      problems.push(`${relative}: is not tracked by git, so it is not shown`);
      continue;
    }
    files.push(file);
    for (const [, specifier] of fs
      .readFileSync(full, "utf8")
      .matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']((?:[./]|file:)[^"']*)["']/g)) {
      const next = path.normalize(path.join(path.dirname(file), specifier));
      if (
        specifier.startsWith("file:") ||
        path.isAbsolute(specifier) ||
        next.startsWith("..")
      )
        problems.push(`${relative}: imports ${specifier}, from outside its procedure`);
      else if (next.startsWith("test/"))
        problems.push(`${relative}: imports ${specifier}, a test file`);
      else if (!fs.existsSync(path.join(root, dir, next)))
        problems.push(`${relative}: imports ${specifier}, which is not there`);
      else queue.push(next);
    }
  }
  return { files: files.sort(), problems };
};

const LANGUAGES = { ".js": "javascript", ".mjs": "javascript", ".json": "json" };

// Highlighted source that must read back as exactly the bytes of the file.
const highlight = (raw, file) => {
  const language = LANGUAGES[path.extname(file)] || "javascript";
  const html = Prism.highlight(raw, Prism.languages[language], language);
  const back = html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  if (back !== raw)
    throw new Error(`${file}: highlighted source does not read back as the file`);
  return { language, html };
};

// A risks file's sections by heading.
const riskSections = (text) => {
  const out = {};
  let name;
  for (const line of text.split("\n")) {
    const heading = line.match(/^## +(.*\S)\s*$/);
    if (heading) out[(name = heading[1])] = "";
    else if (name != undefined) out[name] += `${line}\n`;
  }
  return out;
};

// One domain, laid out in columns by kind in the order a request meets
// them. Its own procedures are at the top of each column and the procedures
// of other domains that they touch are below a line. A column with nothing
// in it is left out.
const NODE = [200, 46];
const columns = (kindOrder, nodes, edges, group) => {
  const [w, h] = NODE;
  const [left, top, across, down, gap] = [30, 44, w + 90, h + 14, 44];
  const used = kindOrder.filter((kind) => nodes.some((n) => n.kind == kind));
  const own = (n) => n.group == group;
  const rows = (keep) =>
    Math.max(
      0,
      ...used.map((kind) => nodes.filter((n) => n.kind == kind && keep(n)).length)
    );
  const others = rows((n) => !own(n)) ? top + rows(own) * down + gap / 2 : undefined;
  const at = {};
  used.forEach((kind, column) => {
    const inColumn = nodes
      .filter((n) => n.kind == kind)
      .sort((a, b) => order(a.id, b.id));
    for (const mine of [true, false])
      inColumn
        .filter((n) => own(n) == mine)
        .forEach((n, row) => {
          at[n.id] = [
            left + column * across + w / 2,
            (mine ? top : others + gap / 2) + row * down + h / 2,
          ];
        });
  });
  // A line leaves the side of its box that faces where it is going. Within a
  // column it leaves and returns on the right.
  const line = (e) => {
    const [[ax, ay], [bx, by]] = [at[e.from], at[e.to]];
    const side = Math.sign(bx - ax);
    if (!side)
      return [
        [ax + w / 2, ay],
        [ax + w / 2 + 34, ay],
        [ax + w / 2 + 34, by],
        [bx + w / 2, by],
      ];
    const [from, to] = [ax + (side * w) / 2, bx - (side * w) / 2];
    return [
      [from, ay],
      [from + side * 30, ay],
      [to - side * 30, by],
      [to, by],
    ];
  };
  return {
    width: left * 2 + used.length * across - 90 + 40,
    height:
      Math.max(0, ...Object.values(at).map(([, y]) => y + h / 2)) + left,
    columns: used.map((kind, column) => ({
      kind,
      x: left + column * across + w / 2,
    })),
    ...(others != undefined && { others }),
    nodes: at,
    edges: Object.fromEntries(edges.map((e) => [e.id, line(e)])),
  };
};

const layout = (nodes, edges, { width, height }) => {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: "LR", nodesep: 26, ranksep: 90, marginx: 30, marginy: 30 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of nodes) g.setNode(id, { width, height });
  for (const e of edges) g.setEdge(e.from, e.to, {}, e.id);
  dagre.layout(g);
  const round = (n) => Math.round(n);
  return {
    width: round(g.graph().width || 0),
    height: round(g.graph().height || 0),
    nodes: Object.fromEntries(
      nodes.map((id) => [id, [round(g.node(id).x), round(g.node(id).y)]])
    ),
    edges: Object.fromEntries(
      edges.map((e) => [
        e.id,
        g.edge(e.from, e.to, e.id).points.map((p) => [round(p.x), round(p.y)]),
      ])
    ),
  };
};

// Builds the whole model. Returns { data, findings, denied }. A finding is
// something the site cannot show truthfully, and fails the build. `denied`
// lists what may appear in shown source and nowhere else: this deployment's
// cloud coordinates.
export const model = (
  root,
  { doc = DOC, guide: guideFile = GUIDE, journeys: journeysFile = JOURNEYS } = {}
) => {
  const findings = [];
  const fail = (message) => {
    if (!findings.includes(message)) findings.push(message);
  };
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const exists = (file) => fs.existsSync(path.join(root, file));

  // config.yaml: whether this application is its own core, and what to keep out.
  const app = exists("config.yaml") ? parse(read("config.yaml")) || {} : {};
  const coreIsOwn = !app.core;
  const denied = new Set();
  const deny = (value) => {
    if (value && typeof value == "object") Object.values(value).forEach(deny);
    else if (value != undefined && String(value).length >= 6)
      denied.add(String(value));
  };
  for (const key of DEPLOYMENT_KEYS) deny(app.vendors?.cloud?.gcp?.[key]);

  let tracked = new Set();
  try {
    tracked = new Set(
      execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
        .split("\0")
        .filter(Boolean)
    );
  } catch {
    fail("this is not a git checkout, so no source can be shown");
  }

  // What the wiring check refuses cannot be drawn as true.
  // Out of scope it does not fail the build, and it is still not true.
  const wiring = checkWiring(root).findings;
  for (const f of wiring) if (inScope(f.path)) fail(f.message);
  const miswired = new Set(wiring.map((f) => f.key));

  const procedures = loadProcedures(root).filter((p) => {
    if (p.error) fail(`${p.dir}: blossm.yaml does not parse`);
    else if (!KINDS.includes(p.config.procedure))
      fail(`${p.dir}: unknown procedure kind "${p.config.procedure}"`);
    return !p.error && KINDS.includes(p.config.procedure);
  });

  const fingerprint = createHash("sha256");
  const included = (file, bytes) =>
    fingerprint.update(`${file}\0`).update(bytes).update("\0");

  // Components.
  const groups = new Map();
  const components = [];
  const byDir = new Map();
  for (const p of procedures) {
    const { procedure, service, domain, context, name } = p.config;
    const id = idFor(p.config);
    if (components.some((c) => c.id == id)) {
      fail(`${p.dir}: a second procedure with the id ${id}`);
      continue;
    }
    const group = groupOf(p.config);
    const scope = inScope(p.dir) ? "in" : "out";
    if (!groups.has(group.id)) groups.set(group.id, { ...group, scope });
    else if (scope == "in") groups.get(group.id).scope = "in";
    const component = {
      id,
      kind: procedure,
      name: name || domain || context || procedure,
      ...(service && { service }),
      ...(domain && { domain }),
      ...(context && { context }),
      group: group.id,
      scope,
      dir: p.dir,
      sources: [],
    };
    components.push(component);
    byDir.set(p.dir, component);
    included(`${p.dir}/blossm.yaml`, read(`${p.dir}/blossm.yaml`));
  }
  const find = (callee) => {
    const p = procedures.find((q) => same(q.config, callee));
    return p && byDir.get(p.dir);
  };
  const configs = procedures.map((p) => p.config);

  // Edges. `quiet` marks what every gateway does alike: it is listed on a
  // procedure's page and left out of the drawings, which it would bury.
  const edges = new Map();
  const edge = ({ type, from, to, mode, label, quiet, evidence, detail }) => {
    const id = `${type}:${from}>${to}`;
    const found = edges.get(id);
    if (!found)
      edges.set(id, {
        id,
        type,
        from,
        to,
        mode,
        label,
        ...(quiet && { quiet }),
        evidence: [evidence],
        ...detail,
      });
    else {
      if (
        !found.evidence.some(
          (e) => JSON.stringify(e) == JSON.stringify(evidence)
        )
      )
        found.evidence.push(evidence);
      for (const action of detail?.actions || [])
        if (!found.actions.includes(action)) found.actions.push(action);
      for (const action of detail?.inline || [])
        if (!(found.inline ||= []).includes(action)) found.inline.push(action);
    }
  };
  const contracts = {};
  for (const p of procedures) {
    const from = byDir.get(p.dir);
    if (!from) continue;
    const config = p.config;
    const contract = (contracts[from.id] = {});
    const [list] = ROUTES[config.procedure] || [];
    const routes = (list && config[list]) || [];
    const targets = new Map();

    // Routes: the gateway's own list is the evidence.
    if (list) {
      contract.routes = routes.map((route) => {
        const target =
          route.network || route.local
            ? undefined
            : find(
                directCallees(
                  { ...config, [list]: [route], testing: {} },
                  { coreIsOwn: false }
                )[0]
              );
        if (target) targets.set(target.id, route);
        return {
          name: route.name,
          ...(target && { target: target.id }),
          protection: route.protection ?? "strict",
          ...(route.privileges && { privileges: route.privileges }),
          ...(route.permissions && { permissions: route.permissions }),
          ...(route.context && { context: route.context }),
          ...(route.subject && { subject: route.subject }),
          // The token key a route asks for, by its logical name.
          ...(route.key && { key: route.key }),
          ...(route.root != undefined && { root: route.root }),
          ...(route.vouched != undefined && { vouched: route.vouched }),
          ...(route.basic && { basic: true }),
          ...(route.network && { passedTo: "another network" }),
          ...(route.local && { local: true }),
        };
      });
    }

    // Calls, by the rule a deploy grants access with.
    contract.missing = [];
    for (const callee of directCallees(config, { coreIsOwn })) {
      const to = find(callee);
      if (!to) {
        contract.missing.push(
          [
            callee.procedure,
            callee.service,
            callee.domain,
            callee.context,
            callee.name,
          ]
            .filter(Boolean)
            .join(" ")
        );
        continue;
      }
      const route = targets.get(to.id);
      edge({
        ...classify(config, callee, !!route),
        from: from.id,
        to: to.id,
        mode:
          callee.queued === false ? "sync" : route ? "sync" : "sync-unspecified",
        evidence: route
          ? { file: `${p.dir}/blossm.yaml`, selector: `${list}: ${route.name}` }
          : {
              file: `${p.dir}/blossm.yaml`,
              selector:
                "the CLI's direct callee rule (@blossm/merge-cli-template, src/direct_callees.js)",
            },
      });
    }

    // Events a command writes, read from its main.js. One the wiring check
    // refuses, for a store that is not there or does not declare it, is not
    // drawn as a write. It is listed apart, as what the store does not
    // declare.
    if (config.procedure == "command") {
      const src = readSource(root, p.dir, "main.js");
      const { events, skipped, unread } = src
        ? emittedEvents(src, config)
        : { events: [], skipped: 0, unread: [] };
      contract.emits = [];
      contract.undeclared = [];
      contract.emitsUnread = skipped;
      contract.carries = [];
      // Events whose action is worked out as the code runs: the pattern each
      // fits and the store it is for.
      contract.unread = unread.flatMap(({ pattern, service, domain }) => {
        const store = find({ service, domain, procedure: "event-store" });
        return store ? [{ pattern, store: store.id }] : [];
      });
      for (const { action, service, domain, carried } of events) {
        const store = find({ service, domain, procedure: "event-store" });
        const at = `${p.dir} ${action}->${service}.${domain}`;
        if (
          !store ||
          miswired.has(`emit-undeclared ${at}`) ||
          miswired.has(`emit-to-missing-store ${at}`)
        ) {
          const named = `${service}.${domain}`;
          if (!contract.undeclared.some((e) => e.action == action && e.store == named))
            contract.undeclared.push({ action, store: named });
          continue;
        }
        // An event written out inside a call to another command is handed
        // to that command, which writes it or passes it on. It is listed,
        // and no write is drawn from here.
        if (carried) {
          if (!contract.carries.some((e) => e.action == action && e.store == store.id))
            contract.carries.push({ action, store: store.id });
          continue;
        }
        if (!contract.emits.some((e) => e.action == action && e.store == store.id))
          contract.emits.push({ action, store: store.id });
        edge({
          type: "writes",
          from: from.id,
          to: store.id,
          mode: "sync",
          label: "writes events",
          evidence: { file: `${p.dir}/main.js`, selector: `action: "${action}"` },
          detail: { actions: [action] },
        });
      }
    }

    // Events a procedure runs on: the store publishes, Pub/Sub delivers. The
    // CLI's own check says whether each is an action of a store that is here.
    contract.consumes = [];
    let delivered = "events" in config;
    if (delivered)
      try {
        checkCommandEvents({
          config: { events: config.events },
          eventStore: "postgres",
          timeout: 0,
          proceduresFn: () => configs,
        });
      } catch (e) {
        delivered = false;
        if (from.scope == "in") fail(`${p.dir}: ${e.message}`);
      }
    for (const rule of delivered ? eventRules(config.events) : []) {
      const store = find({
        domain: rule.domain,
        service: rule.service,
        procedure: "event-store",
      });
      contract.consumes.push({ action: rule.action, store: store.id });
      // A command that answers with `afterCommit` for this rule has the
      // request that saved the event run its work too, and wait for it.
      const own = config.procedure == "command" && readSource(root, p.dir, "main.js");
      const inline =
        own && /\bafterCommit\b/.test(own) && own.includes(`"${rule.id}"`);
      edge({
        type: "subscribes",
        from: store.id,
        to: from.id,
        mode: "pubsub",
        label: "delivers events",
        evidence: { file: `${p.dir}/blossm.yaml`, selector: `events: ${rule.id}` },
        detail: { actions: [rule.action], ...(inline && { inline: [rule.action] }) },
      });
    }

    // What blossm.yaml says of the procedure itself. Runtime identities,
    // environment values and test values are never copied.
    if (config.payload) contract.payload = config.payload;
    if (config.root != undefined) contract.root = config.root;
    if (config.contexts) contract.contexts = config.contexts;
    if (config.actions) contract.actions = config.actions;
    if (config.schema) contract.schema = config.schema;
    if (config.procedure == "view-store") {
      contract.grouped = !!config.group;
      contract.one = !!config.one;
    }
    const responses = ((config.testing || {}).steps || [])
      .filter((step) => step && step.response != undefined)
      .map((step) => JSON.stringify(shapeOf(step.response)));
    if (responses.length)
      contract.responseShapes = [...new Set(responses)]
        .sort()
        .map((s) => JSON.parse(s));
  }

  // Behaviour rows and the risks they name. Authored, and shown as such. The
  // behaviour check owns whether the document is there, every row is of one
  // procedure and no two rows share an id.
  for (const f of checkBehaviour(root, { doc }).findings) fail(f.message);
  const risks = new Map();
  const risksOf = (file) => {
    if (!risks.has(file)) {
      const text = exists(file) ? read(file) : undefined;
      if (text != undefined) included(file, text);
      risks.set(file, text == undefined ? undefined : riskSections(text));
    }
    return risks.get(file);
  };
  if (exists(doc)) {
    const text = read(doc);
    included(doc, text);
    for (const row of parseRows(text)) {
      if (!contracts[row.id] || contracts[row.id].behaviour) continue;
      const named = [];
      for (const [, file, listed] of (row.parts.Risks || "").matchAll(
        /`([^`]+)`(?:\s*\(([^)]*)\))?/g
      ))
        for (const section of listed
          ? listed.split(",").map((s) => s.trim())
          : []) {
          const body = risksOf(file)?.[section];
          if (body != undefined) named.push({ file, section, text: body.trim() });
        }
      contracts[row.id].behaviour = { file: doc, parts: row.parts, risks: named };
    }
  }

  // Source, exactly as it is on disk, for what is in scope.
  const sources = {};
  for (const p of procedures) {
    const component = byDir.get(p.dir);
    if (!component || component.scope == "out") continue;
    const { files, problems } = sourcePaths(root, p.dir, tracked);
    problems.forEach(fail);
    for (const file of files) {
      const relative = `${p.dir}/${file}`;
      const raw = read(relative);
      const reason = unsafe(raw);
      if (reason) {
        fail(`${relative}: ${reason}, so it cannot be shown. Correct the file.`);
        continue;
      }
      included(relative, raw);
      sources[relative] = { ...highlight(raw, file), raw, sha256: sha(raw) };
      component.sources.push(relative);
    }
  }

  // The first page's words, held to every kind and domain that is in scope.
  const scoped = components.filter((c) => c.scope == "in");
  const scopedGroups = [...new Set(scoped.map((c) => c.group))].sort(order);
  const of = (kind) => scoped.filter((c) => c.kind == kind);
  const known = [...edges.values()];
  const stores = new Set(of("event-store").map((c) => c.id));
  // Every view gateway also serves the framework's own `GET /`, which names
  // a view's update channel and reads no token. It is in no `routes` list.
  const routes = scoped.flatMap((c) => [
    ...(contracts[c.id].routes || []).map((route) => ({ ...route, id: `${c.id}#${route.name}` })),
    ...(c.kind == "view-gateway" ? [{ id: `${c.id}#/`, protection: "none" }] : []),
  ]);
  // What breaks each rule the first page states, as far as it can be read.
  const broken = {
    // A domain keeps its events in a store of its own.
    "event-store": scopedGroups.filter((id) => !of("event-store").some((c) => c.group == id)),
    // A route asks for a token, and takes nothing in place of one.
    token: routes
      .filter((route) => route.protection != "strict" || route.basic)
      .map((route) => route.id),
    // A command writes events. One with no write drawn, whose code neither
    // logs events nor answers with any, does not.
    // ponytail: read from main.js alone; a helper file that built the
    // answer's events would be missed.
    "writes-events": of("command")
      .filter(
        (c) =>
          !known.some((e) => e.type == "writes" && e.from == c.id) &&
          !contracts[c.id].emitsUnread &&
          !writesEvents(readSource(root, c.dir, "main.js") || "")
      )
      .map((c) => c.id),
    // A fact reads events.
    "reads-events": of("fact")
      .filter((c) => !known.some((e) => e.from == c.id && stores.has(e.to)))
      .map((c) => c.id),
  };
  const { guide, findings: unguided } = readGuide(root, guideFile, {
    kinds: KINDS.filter((kind) => scoped.some((c) => c.kind == kind)),
    groups: scopedGroups,
    broken,
    things: [...scopedGroups, ...scoped.map((c) => c.id), ...routes.map((route) => route.id)],
  });
  unguided.forEach(fail);
  if (exists(guideFile)) included(guideFile, read(guideFile));
  // The order a request meets the kinds in, then any the guide leaves out.
  const guided = guide
    ? [...guide.request, ...guide.ways.flatMap((way) => way.steps)].map(
        (step) => step.kind
      )
    : [];
  const kindOrder = [
    ...guided.filter((kind) => KINDS.includes(kind)),
    ...KINDS.filter((kind) => !guided.includes(kind)),
  ];

  // The steps of each end-to-end scenario, by the words the scenario gives
  // them. Nothing else of a scenario is read or shown.
  const scenarios = [...tracked]
    .filter((file) => path.dirname(file) == SCENARIOS && file.endsWith(".mjs"))
    .map((file) => {
      const [, number, name] = path.basename(file).match(/^(?:(\d+)_)?(.*)\.mjs$/);
      const raw = read(file);
      included(file, raw);
      // A step that is commented out is not a step.
      const text = stripComments(raw);
      const steps = [
        ...text.matchAll(/\bstep\(\s*("(?:[^"\\\n]|\\.)*")\s*,/g),
      ].map((found) => ({
        label: JSON.parse(found[1]),
        line: text.slice(0, found.index).split("\n").length,
      }));
      if (steps.length != [...text.matchAll(/\bstep\(/g)].length)
        fail(`${file}: a step is not named by a plain string in double quotes`);
      return { file, number: Number(number ?? 0), title: name.replace(/_/g, " "), steps };
    })
    .sort((a, b) => a.number - b.number || order(a.file, b.file))
    .map(({ number, ...scenario }) => scenario);

  // Where things are drawn. Worked out here so the page ships no layout code.
  const byId = new Map(components.map((c) => [c.id, c]));
  const all = [...edges.values()].sort((a, b) => order(a.id, b.id));

  // The authored journeys, held to the scenarios, edges and code above.
  const { journeys, findings: untraced } = readJourneys(root, journeysFile, {
    components,
    edges: all,
    contracts,
    scenarios,
    sources,
  });
  untraced.forEach(fail);
  if (exists(journeysFile)) included(journeysFile, read(journeysFile));
  const drawn = all.filter((e) => !e.quiet);
  const groupList = [...groups.values()].sort((a, b) => order(a.id, b.id));
  const groupOfComponent = new Map(components.map((c) => [c.id, c.group]));
  const between = (scoped) => {
    const pairs = new Map();
    for (const e of drawn) {
      const [a, b] = [groupOfComponent.get(e.from), groupOfComponent.get(e.to)];
      if (a == b || !scoped.has(a) || !scoped.has(b)) continue;
      const id = `${a}>${b}`;
      if (!pairs.has(id)) pairs.set(id, { id, from: a, to: b, count: 0 });
      pairs.get(id).count++;
    }
    return [...pairs.values()];
  };
  const layouts = {};
  for (const [name, scoped] of [
    ["atlas", groupList.filter((g) => g.scope == "in")],
    ["atlas-all", groupList],
  ]) {
    const ids = scoped.map((g) => g.id);
    const links = between(new Set(ids));
    layouts[name] = { links, ...layout(ids, links, { width: 180, height: 60 }) };
  }
  for (const group of groupList) {
    const inside = components.filter((c) => c.group == group.id).map((c) => c.id);
    const touching = drawn.filter(
      (e) => inside.includes(e.from) || inside.includes(e.to)
    );
    const nodes = [
      ...new Set([...inside, ...touching.flatMap((e) => [e.from, e.to])]),
    ];
    layouts[`group:${group.id}`] = columns(
      kindOrder,
      nodes.map((id) => byId.get(id)),
      touching,
      group.id
    );
  }

  const version = (name) => {
    const file = `node_modules/${name}/package.json`;
    return exists(file) ? JSON.parse(read(file)).version : undefined;
  };
  return {
    findings,
    denied: [...denied].sort(order),
    data: {
      schemaVersion: SCHEMA_VERSION,
      fingerprint: fingerprint.digest("hex"),
      toolboxVersions: {
        "@blossm/cli": version("@blossm/cli"),
        "@blossm/merge-cli-template": version("@blossm/merge-cli-template"),
      },
      kinds: kindOrder,
      ...(guide && { guide }),
      scenarios,
      ...(journeys && { journeys }),
      groups: groupList,
      components: components.sort((a, b) => order(a.id, b.id)),
      edges: all,
      contracts,
      sources,
      layouts,
    },
  };
};
