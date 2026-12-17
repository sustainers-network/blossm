// Fails when procedure configuration (blossm.yaml) and code disagree.
// Usage: node tools/check_wiring.mjs [--all]
//
// Static checks only: nothing is imported or executed from the procedures.
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import lockEntries from "@blossm/merge-cli-template/src/yarn_lock.js";
import { storeKind } from "@blossm/merge-cli-template/src/deployment_config.js";
import { report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// Known failures on master, keyed by exact finding, with a reason each.
// Delete an entry when its fix merges; the gate warns when
// an entry no longer matches anything.
const KNOWN = {};

const SKIP_DIRS = new Set(["node_modules", ".git", "docs", "tasks", "tools"]);
// The files the generated service imports at startup, per procedure kind.
export const SOURCE_FILES = [
  "deps.js",
  "main.js",
  "normalize.js",
  "validate.js",
  "fill.js",
  "handlers.js",
];
// Files a procedure kind cannot be built without.
const REQUIRED = {
  command: ["main.js"],
  fact: ["main.js"],
  "event-store": ["handlers.js"],
  projection: ["handlers.js"],
};
// Procedure kind to its directory in the installed CLI.
const CLI_DIR = {
  command: "command",
  fact: "fact",
  "event-store": "event_store",
  projection: "projection",
};

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === "blossm.yaml") out.push(p);
  }
  return out;
};

// Every directory with a blossm.yaml: { dir (relative), config, error }.
export const loadProcedures = (root) =>
  walk(root)
    .sort()
    .map((file) => {
      const dir = path.relative(root, path.dirname(file)) || ".";
      try {
        return { dir, config: parse(fs.readFileSync(file, "utf8")) || {} };
      } catch (e) {
        return { dir, config: {}, error: e.message.split("\n")[0] };
      }
    });

// Blanks out comments, keeping offsets and line breaks.
export const stripComments = (src) =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(
      /(^|[^:"'`\\])\/\/.*$/gm,
      (m, before) => before + " ".repeat(m.length - before.length)
    );

const read = (root, dir, file) => {
  const p = path.join(root, dir, file);
  return fs.existsSync(p) ? stripComments(fs.readFileSync(p, "utf8")) : null;
};

// The text from the opening bracket at `start` to its matching close.
const balanced = (src, start) => {
  let depth = 0;
  for (let i = start; i < src.length; i++) {
    if ("{[(".includes(src[i])) depth++;
    else if ("}])".includes(src[i]) && --depth === 0)
      return src.slice(start, i + 1);
  }
  return src.slice(start);
};

// Removes everything nested inside the given object literal text.
const shallow = (objectText) => {
  let out = "";
  let depth = 0;
  for (const ch of objectText.slice(1, -1)) {
    if ("{[(".includes(ch)) depth++;
    else if ("}])".includes(ch)) depth--;
    else if (depth === 0) out += ch;
  }
  return out;
};

// ponytail: bracket counting ignores brackets inside string literals. Good
// enough for the handler and event objects here; use a parser if it misfires.
const handlerKeys = (src) => {
  const start = src.indexOf("{", src.indexOf("export default"));
  if (start < 0) return null;
  const keys = [];
  const re =
    /(?:^|,)\s*(?:async\s+)?(?:"([^"]+)"|'([^']+)'|([\w$]+))\s*(?=:|$)/g;
  let m;
  const body = shallow(balanced(src, start));
  while ((m = re.exec(body))) keys.push(m[1] ?? m[2] ?? m[3]);
  return keys;
};

// The value of `key` in a flattened object literal: a string when literal or
// when it names this procedure's own value, undefined when absent, null when
// it cannot be resolved statically.
const property = (flat, key, own) => {
  const m = flat.match(
    new RegExp(
      `(?:^|,)\\s*${key}\\b\\s*(?::\\s*(?:"([^"]*)"|'([^']*)'|([^,]+)))?`
    )
  );
  if (!m) return undefined;
  if (m[1] ?? m[2]) return m[1] ?? m[2];
  if (m[3] && m[3].trim() === `process.env.${key.toUpperCase()}`) return own;
  return null;
};

const packageName = (specifier) =>
  specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];

const importedPackages = (src) => {
  const names = new Set();
  const re =
    /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(src))) {
    const s = m[1];
    if (s.startsWith(".") || s.startsWith("/") || s.startsWith("node:"))
      continue;
    if (!builtinModules.includes(packageName(s))) names.add(packageName(s));
  }
  return names;
};

// Whether the braces from `open` to `close` take a value apart instead of
// making one: `const { action } = event`, or a parameter of an arrow function
// such as `({ action, payload }, state) => ...`. Neither is an event.
const isPattern = (src, open, close) => {
  if (/^\s*=(?![=>])/.test(src.slice(close))) return true;
  let depth = 0;
  let at = open - 1;
  for (; at >= 0; at--) {
    if ("}])".includes(src[at])) depth++;
    else if ("{[(".includes(src[at]) && depth-- === 0) break;
  }
  return (
    at >= 0 &&
    src[at] === "(" &&
    /^\s*=>/.test(src.slice(at + balanced(src, at).length))
  );
};

// Whether the bracket opened at `open` is inside the argument of a call to
// `commandFn`: what is written there is handed to another command.
const handedOn = (src, open) => {
  let depth = 0;
  for (let at = open - 1; at >= 0; at--) {
    if ("}])".includes(src[at])) depth++;
    else if ("{[(".includes(src[at]) && depth-- === 0) {
      if (src[at] === "(" && /\bcommandFn\s*$/.test(src.slice(0, at))) return true;
      depth = 0;
    }
  }
  return false;
};

// Whether a command's main.js writes events, as far as that can be read
// without running it: it calls `logEventsFn`, or makes an object with an
// `events` property that is not handed to another command. Taking `events`
// out of a value, or passing it on inside a call to `commandFn`, writes
// nothing. `src` has its comments blanked out.
export const writesEvents = (src) => {
  if (/\blogEventsFn\s*\(/.test(src)) return true;
  const re = /(?:^|[,{\s])events\s*[:,}]/g;
  let m;
  while ((m = re.exec(src))) {
    let depth = 0;
    let open = src.indexOf("events", m.index);
    for (; open >= 0; open--) {
      if ("}])".includes(src[open])) depth++;
      else if ("{[(".includes(src[open]) && depth-- === 0) break;
    }
    if (open < 0 || src[open] !== "{") continue;
    if (isPattern(src, open, open + balanced(src, open).length)) continue;
    if (!handedOn(src, open)) return true;
  }
  return false;
};

// The events a command's main.js emits, as far as they can be read without
// running it: each with its action, the service and domain of the store it is
// sent to, and the fields of its payload when that is written out. `skipped`
// counts the ones whose action, domain or service is not a literal. One
// written out inside a call to another command is `carried`: this command
// hands it on and does not write it. `unread` lists the skipped ones whose
// action is a template and whose store is known: each with the pattern its
// action fits, the parts worked out as the code runs left open. `src` has
// its comments blanked out, and `config` is the command's blossm.yaml.
export const emittedEvents = (src, config) => {
  const events = [];
  const unread = [];
  let skipped = 0;
  const re = /(?:^|[,{\s])action\s*(?::\s*(?:"([^"]*)"|'([^']*)'))?/g;
  let m;
  while ((m = re.exec(src))) {
    const at = src.indexOf("action", m.index);
    // Only object properties: `action: ...` or shorthand `action,`.
    if (!/^action\s*[:,}]/.test(src.slice(at))) continue;
    const action = m[1] ?? m[2];
    let depth = 0;
    let open = at;
    for (; open >= 0; open--) {
      if ("}])".includes(src[open])) depth++;
      else if ("{[(".includes(src[open]) && depth-- === 0) break;
    }
    if (open < 0 || src[open] !== "{") continue;
    const event = balanced(src, open);
    if (isPattern(src, open, open + event.length)) continue;
    const flat = shallow(event);
    // An emitted event always carries a root or a payload.
    if (!/(?:^|,)\s*(?:root|payload)\b/.test(flat)) continue;
    const domain = property(flat, "domain", config.domain);
    const service = property(flat, "service", config.service);
    if (!action || domain === null || service === null) {
      skipped++;
      const [, template] = src.slice(at).match(/^action\s*:\s*`([^`]*)`/) || [];
      if (template != undefined && domain !== null && service !== null)
        unread.push({
          pattern: template
            .split(/\$\{[^}]*\}/)
            .map((fixed) => fixed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
            .join(".+"),
          service: service ?? config.service,
          domain: domain ?? config.domain,
        });
      continue;
    }
    const payloadAt = event.search(/[,{]\s*payload\s*:\s*\{/);
    events.push({
      action,
      service: service ?? config.service,
      domain: domain ?? config.domain,
      ...(handedOn(src, open) && { carried: true }),
      payloadFields:
        payloadAt < 0
          ? []
          : handlerKeys(
              `export default ${balanced(
                event,
                event.indexOf("{", payloadAt + 1)
              )}`
            ) || [],
    });
  }
  return { events, skipped, unread };
};

// A file of a procedure with its comments blanked out, or null without one.
export const readSource = (root, dir, file) => read(root, dir, file);

export const check = (
  root,
  { cliSrc = path.join(REPO, "node_modules/@blossm/cli/src") } = {}
) => {
  const findings = [];
  const add = (code, dir, detail, message, everywhere) => {
    const key = `${code} ${dir} ${detail}`;
    if (!findings.some((f) => f.key === key))
      findings.push({
        key,
        path: `${dir}/`,
        message: `${dir}: ${message}`,
        ...(everywhere && { everywhere }),
      });
  };
  const procedures = loadProcedures(root);
  const kind = (k) => procedures.filter((p) => p.config.procedure === k);
  const same = (a, b) => (a ?? null) === (b ?? null);
  const storeFor = (domain, service) =>
    kind("event-store").find(
      (p) => p.config.domain === domain && p.config.service === service
    );

  // a. every blossm.yaml parses, names its procedure and has its entry file.
  for (const p of procedures) {
    if (p.error)
      add(
        "yaml-parse",
        p.dir,
        "blossm.yaml",
        `blossm.yaml does not parse: ${p.error}`
      );
    else if (!p.config.procedure)
      add(
        "missing-file",
        p.dir,
        "blossm.yaml:procedure",
        "blossm.yaml has no `procedure:`"
      );
    for (const file of REQUIRED[p.config.procedure] || [])
      if (!fs.existsSync(path.join(root, p.dir, file)))
        add(
          "missing-file",
          p.dir,
          file,
          `${p.config.procedure} has no ${file}`
        );
  }

  // Every procedure runs as an identity of its own, and config.yaml names
  // none for all of them: the CLI refuses a deployment without its own, and
  // a shared one holds every sharer's access. Google caps the part before the
  // @ at 30 characters. Enforced out of scope too: a name is taken there as
  // much as anywhere.
  const configFile = path.join(root, "config.yaml");
  const app = fs.existsSync(configFile)
    ? parse(fs.readFileSync(configFile, "utf8"))
    : null;
  if (Object.hasOwn(app?.vendors?.cloud?.gcp ?? {}, "runtimeServiceAccounts"))
    findings.push({
      key: "shared-runtime-identity config.yaml",
      path: "config.yaml",
      message:
        "config.yaml: names `vendors.cloud.gcp.runtimeServiceAccounts`, an identity for every procedure that names none",
    });
  const identities = new Map();
  for (const p of procedures) {
    if (p.error || !p.config.procedure) continue;
    const accounts = Object.entries(p.config.runtimeServiceAccounts ?? {});
    if (!accounts.length)
      add(
        "no-runtime-identity",
        p.dir,
        "blossm.yaml",
        "blossm.yaml names no `runtimeServiceAccounts`",
        true
      );
    for (const [env, account] of accounts) {
      const id = String(account).split("@")[0];
      const sharer = identities.get(`${env} ${account}`);
      if (sharer)
        add(
          "shared-runtime-identity",
          p.dir,
          `${env}:${id}`,
          `runs as ${id} in ${env}, and so does ${sharer}`,
          true
        );
      else identities.set(`${env} ${account}`, p.dir);
      if (id.length > 30)
        add(
          "runtime-identity-too-long",
          p.dir,
          `${env}:${id}`,
          `${id} is longer than the 30 characters Google allows`,
          true
        );
    }
  }

  // b. every route of a gateway has a procedure behind it.
  const routes = [
    ["command-gateway", "commands", ["command"]],
    ["fact-gateway", "facts", ["fact"]],
    ["view-gateway", "views", ["view-store", "view-composite"]],
  ];
  for (const [gatewayKind, list, targetKinds] of routes)
    for (const g of kind(gatewayKind))
      for (const route of g.config[list] || []) {
        if (route.network || route.local) continue;
        const kinds = route.procedure ? [route.procedure] : targetKinds;
        const found = procedures.some(
          (p) =>
            kinds.includes(p.config.procedure) &&
            p.config.name === route.name &&
            (gatewayKind === "view-gateway"
              ? same(p.config.context, g.config.context)
              : same(p.config.domain, g.config.domain) &&
                same(p.config.service, g.config.service))
        );
        if (!found)
          add(
            "route-without-procedure",
            g.dir,
            `${kinds[0].split("-")[0]}:${route.name}`,
            `routes ${kinds.join(" or ")} \`${route.name}\`` +
              (gatewayKind === "view-gateway"
                ? ` (context ${g.config.context})`
                : ` (domain ${g.config.domain}, service ${g.config.service})`) +
              ", but no such procedure exists"
          );
      }

  // c. an event store's declared actions and its handlers are the same set.
  for (const p of kind("event-store")) {
    const src = read(root, p.dir, "handlers.js");
    const handlers = src && handlerKeys(src);
    if (!handlers) continue;
    const declared = p.config.actions || [];
    for (const a of declared)
      if (!handlers.includes(a))
        add(
          "action-without-handler",
          p.dir,
          a,
          `declares action \`${a}\` but handlers.js has no handler for it`
        );
    for (const h of handlers)
      if (!declared.includes(h))
        add(
          "handler-undeclared",
          p.dir,
          h,
          `handlers.js handles \`${h}\`, which blossm.yaml \`actions\` does not declare`
        );
  }

  // d. every action a command emits is declared by the store it is sent to.
  let skippedEmits = 0;
  for (const p of kind("command")) {
    const src = read(root, p.dir, "main.js");
    if (!src) continue;
    const { events, skipped } = emittedEvents(src, p.config);
    skippedEmits += skipped;
    for (const { action, service, domain, payloadFields } of events) {
      const target = [service, domain];
      const store = storeFor(domain, service);
      if (!store)
        add(
          "emit-to-missing-store",
          p.dir,
          `${action}->${target.join(".")}`,
          `main.js emits \`${action}\` to the ${target.join(
            "."
          )} event store, which does not exist`
        );
      else if (!(store.config.actions || []).includes(action))
        add(
          "emit-undeclared",
          p.dir,
          `${action}->${target.join(".")}`,
          `main.js emits \`${action}\` to ${store.dir}, which does not declare that action`
        );
      // The store saves only the payload fields its schema declares.
      if (store)
        for (const field of payloadFields)
          if (!(field in (store.config.schema || {})))
            add(
              "payload-field-not-in-schema",
              p.dir,
              `${action}.${field}->${target.join(".")}`,
              `main.js emits \`${action}\` with payload field \`${field}\`, which the schema of ${store.dir} does not declare, so the store drops it`
            );
    }
  }

  // e. every imported package is in the procedure's image. The image installs
  // the production dependencies of the release's base manifest and of
  // blossm.yaml, and what they ask for in turn, from the procedure's yarn.lock
  // or else the release's lock for its kind and store.
  const release = JSON.parse(
    fs.readFileSync(path.join(cliSrc, "build_release/release.json"), "utf8")
  );
  for (const p of procedures) {
    const cliDir = CLI_DIR[p.config.procedure];
    if (!cliDir) continue;
    // A selected store's base manifest, where it has one, replaces the kind's.
    const store = storeKind(app ?? {}, p.config.procedure);
    const overlay = path.join(cliSrc, cliDir, store ?? "", "deploy/src");
    const base = JSON.parse(
      fs.readFileSync(
        path.join(
          fs.existsSync(overlay) ? overlay : path.join(cliSrc, cliDir, "deploy/src"),
          "base_config.json"
        ),
        "utf8"
      )
    );
    const selected = release.locks[p.config.procedure];
    const own = path.join(root, p.dir, "yarn.lock");
    const entries = new Map(
      lockEntries(
        fs.existsSync(own)
          ? own
          : path.join(
              cliSrc,
              "build_release",
              typeof selected == "string" ? selected : selected[store]
            )
      ).flatMap((e) => e.selectors.map((s) => [s, e]))
    );
    // devDependencies do not count: the image installs production ones only.
    // ponytail: a package reached in turn is counted as importable, as Yarn
    // hoists it to the top unless two versions of it are installed.
    const provided = new Set();
    const visited = new Set();
    const visit = (name, spec) => {
      provided.add(name);
      const entry = entries.get(`${name}@${spec}`);
      if (!entry || visited.has(entry)) return;
      visited.add(entry);
      for (const [n, s] of Object.entries({
        ...entry.dependencies,
        ...entry.optionalDependencies,
      }))
        visit(n, s);
    };
    for (const [name, spec] of Object.entries({
      ...base.dependencies,
      ...p.config.dependencies,
    }))
      visit(name, spec);
    for (const file of SOURCE_FILES) {
      const src = read(root, p.dir, file);
      for (const name of src ? importedPackages(src) : [])
        if (!provided.has(name))
          add(
            "undeclared-import",
            p.dir,
            `${file}:${name}`,
            `${file} imports \`${name}\`, which neither blossm.yaml \`dependencies\` nor the release's runtime dependencies of a ${p.config.procedure} install`
          );
    }
  }

  return {
    findings,
    notes: [
      `${procedures.length} blossm.yaml files checked`,
      `${skippedEmits} emitted events skipped because the action, domain or service is not a literal`,
    ],
  };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(report({ name: "check-wiring", known: KNOWN, ...check(REPO) }));
