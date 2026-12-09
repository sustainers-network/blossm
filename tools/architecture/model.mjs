// The architecture site's data, made from what already defines the system:
// each procedure's blossm.yaml, the CLI's rule for who calls whom, the events a
// command's main.js emits, the behaviour document's rows and the source files
// themselves. Nothing here is a second statement of a rule: every edge names
// the file it was read from.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { parse } from "yaml";
import dagre from "@dagrejs/dagre";
import Prism from "prismjs";
import directCallees from "@blossm/merge-cli-template/src/direct_callees.js";
import eventRules from "@blossm/merge-cli-template/src/event_rules.js";
import {
  emittedEvents,
  loadProcedures,
  readSource,
  SOURCE_FILES,
} from "../check_wiring.mjs";
import { KINDS, same } from "../deploy_all.mjs";
import { DOC, idFor, parseRows } from "../check_behaviour.mjs";
import { OUT_OF_SCOPE } from "../gate.mjs";
import { unsafe } from "./safety.mjs";

export const SCHEMA_VERSION = 1;

// Per gateway kind: its list of routes and the kinds a route can be to.
const ROUTES = {
  "command-gateway": ["commands", ["command"]],
  "fact-gateway": ["facts", ["fact"]],
  "view-gateway": ["views", ["view-store", "view-composite"]],
};

// By code unit, so every computer puts things in the same order.
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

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
  if (callee.procedure == "fact" && (kind == "projection" || kind == "view-store"))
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
// those import from inside the procedure's directory. Tests are not source.
const sourcePaths = (root, dir) => {
  const seen = [];
  const queue = SOURCE_FILES.filter((f) => fs.existsSync(path.join(root, dir, f)));
  while (queue.length) {
    const file = queue.shift();
    if (seen.includes(file)) continue;
    seen.push(file);
    const text = fs.readFileSync(path.join(root, dir, file), "utf8");
    for (const [, specifier] of text.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(?\s*)["'](\.[^"']+)["']/g
    )) {
      const next = path.normalize(path.join(path.dirname(file), specifier));
      if (next.startsWith("..") || next.startsWith("test/")) continue;
      if (fs.existsSync(path.join(root, dir, next))) queue.push(next);
    }
  }
  return seen.sort();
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

// Builds the whole model. Returns { data, findings }: a finding is something
// the site cannot show truthfully, and fails the build.
export const model = (root, { doc = DOC } = {}) => {
  const findings = [];
  const fail = (message) => findings.push(message);
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const exists = (file) => fs.existsSync(path.join(root, file));

  // Only whether this application is its own core is read from config.yaml.
  const app = exists("config.yaml") ? parse(read("config.yaml")) || {} : {};
  const coreIsOwn = !app.core;

  const procedures = loadProcedures(root).filter((p) => {
    if (p.error) fail(`${p.dir}: blossm.yaml does not parse`);
    else if (!KINDS.includes(p.config.procedure))
      fail(`${p.dir}: unknown procedure kind "${p.config.procedure}"`);
    return !p.error && KINDS.includes(p.config.procedure);
  });

  const fingerprint = createHash("sha256");
  const included = (file, bytes) => fingerprint.update(`${file}\0`).update(bytes).update("\0");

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
    const scope = OUT_OF_SCOPE.some((prefix) => `${p.dir}/`.startsWith(prefix))
      ? "out"
      : "in";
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

  // Edges.
  const edges = new Map();
  // `quiet` marks what every gateway does alike: it is listed on a procedure's
  // page and left out of the drawings, which it would bury.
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
      if (!found.evidence.some((e) => JSON.stringify(e) == JSON.stringify(evidence)))
        found.evidence.push(evidence);
      for (const action of detail?.actions || [])
        if (!found.actions.includes(action)) found.actions.push(action);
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
        else if (!route.network && !route.local && from.scope == "in")
          fail(`${p.dir}: route \`${route.name}\` has no procedure behind it`);
        return {
          name: route.name,
          ...(target && { target: target.id }),
          protection: route.protection ?? "strict",
          ...(route.privileges && { privileges: route.privileges }),
          ...(route.context && { context: route.context }),
          ...(route.subject && { subject: route.subject }),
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
          [callee.procedure, callee.service, callee.domain, callee.context, callee.name]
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
              selector: "the CLI's direct callee rule (@blossm/merge-cli-template, src/direct_callees.js)",
            },
      });
    }

    // Events a command writes, read from its main.js.
    if (config.procedure == "command") {
      const src = readSource(root, p.dir, "main.js");
      const { events, skipped } = src
        ? emittedEvents(src, config)
        : { events: [], skipped: 0 };
      contract.emits = [];
      contract.emitsUnread = skipped;
      for (const { action, service, domain } of events) {
        const store = find({ service, domain, procedure: "event-store" });
        if (!store) {
          if (from.scope == "in")
            fail(`${p.dir}: emits \`${action}\` to ${service}.${domain}, a store that is not here`);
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

    // Events a procedure runs on: the store publishes, Pub/Sub delivers.
    contract.consumes = [];
    for (const rule of eventRules(config.events)) {
      const store = find({ domain: rule.domain, service: rule.service, procedure: "event-store" });
      if (!store) {
        if (from.scope == "in")
          fail(`${p.dir}: runs on \`${rule.id}\`, from a store that is not here`);
        continue;
      }
      contract.consumes.push({ action: rule.action, store: store.id });
      edge({
        type: "subscribes",
        from: store.id,
        to: from.id,
        mode: "pubsub",
        label: "delivers events",
        evidence: { file: `${p.dir}/blossm.yaml`, selector: `events: ${rule.id}` },
        detail: { actions: [rule.action] },
      });
    }

    // What blossm.yaml says of the procedure itself. Runtime identities,
    // environment values and test values are never copied.
    if (config.payload) contract.payload = config.payload;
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
      contract.responseShapes = [...new Set(responses)].sort().map((s) => JSON.parse(s));
  }

  // Behaviour rows and the risks they name. Authored, and shown as such.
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
      if (!contracts[row.id]) continue;
      const named = [];
      for (const [, file, listed] of (row.parts.Risks || "").matchAll(
        /`([^`]+)`(?:\s*\(([^)]*)\))?/g
      ))
        for (const section of listed ? listed.split(",").map((s) => s.trim()) : []) {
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
    for (const file of sourcePaths(root, p.dir)) {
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

  // Where things are drawn. Worked out here so the page ships no layout code.
  const all = [...edges.values()].sort((a, b) => order(a.id, b.id));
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
    layouts[name] = { links, ...layout(ids, links, { width: 150, height: 170 }) };
  }
  for (const group of groupList) {
    const inside = components.filter((c) => c.group == group.id).map((c) => c.id);
    const touching = drawn.filter(
      (e) => inside.includes(e.from) || inside.includes(e.to)
    );
    const nodes = [...new Set([...inside, ...touching.flatMap((e) => [e.from, e.to])])];
    layouts[`group:${group.id}`] = layout(nodes, touching, { width: 200, height: 46 });
  }

  const version = (name) => {
    const file = `node_modules/${name}/package.json`;
    return exists(file) ? JSON.parse(read(file)).version : undefined;
  };
  for (const c of components) c.sources.sort();
  return {
    findings,
    data: {
      schemaVersion: SCHEMA_VERSION,
      fingerprint: fingerprint.digest("hex"),
      toolboxVersions: {
        "@blossm/cli": version("@blossm/cli"),
        "@blossm/merge-cli-template": version("@blossm/merge-cli-template"),
      },
      kinds: KINDS,
      groups: groupList,
      components: components.sort((a, b) => order(a.id, b.id)),
      edges: all,
      contracts,
      sources,
      layouts,
    },
  };
};
