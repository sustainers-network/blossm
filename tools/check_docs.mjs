// Fails when this repository's Markdown points at something that is not
// there, or says a CLI version the manifest does not pin:
//   - a relative link, inline or a reference definition, whose file or
//     directory does not exist;
//   - a link's `#anchor` that is no heading, ATX or Setext (GitHub's slug),
//     or `id` of the file it points at;
//   - an owner-excerpt marker inside fenced code, or a marker-shaped
//     comment that is not a line of its own, exactly
//       <!-- owner-excerpt:start <id> -->
//       <!-- owner-excerpt:end <id> -->
//     and a block that is not closed, is nested, or has an id used before.
//     A block is the lines between the two, and is what another
//     repository's guide quotes word for word;
//   - a CLI pin that disagrees: package.json's exact `@blossm/cli`, the
//     version package-lock.json holds for it, and every "pins `@blossm/cli` to
//     exactly `<version>`" in the docs must be one version, and each file
//     in PIN_STATED must say it;
//   - a concrete IAM identity, a `user:`, `group:` or `serviceAccount:`
//     member with an address or a service-account address, anywhere in
//     the file. Docs name them with placeholders such as <BUILD_IDENTITY>.
// Links to other sites are not followed. Test fixtures are not read.
// Usage: node tools/check_docs.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { report } from "./gate.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));

const SKIP = new Set(["node_modules", ".git", "fixtures"]);

const markdownFiles = (root, dir = "") => {
  const found = [];
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...markdownFiles(root, rel));
    else if (entry.name.endsWith(".md")) found.push(rel);
  }
  return found.sort();
};

// Every line with its number and whether it is fenced code, a fence line
// counting as code.
const lined = (text) => {
  let fence;
  return text.split("\n").map((line, i) => {
    const opener = line.match(/^\s*(```+|~~~+)/);
    const inside = fence !== undefined;
    if (inside) {
      if (opener && opener[1][0] === fence[0] && opener[1].length >= fence.length) fence = undefined;
    } else if (opener) fence = opener[1];
    return { line: i + 1, raw: line, code: inside || Boolean(opener) };
  });
};

// The lines outside fenced code. Inline code is blanked, so that a link or
// heading written as code is not read as one.
const prose = (text) =>
  lined(text)
    .filter(({ code }) => !code)
    .map(({ line, raw }) => ({ line, text: raw.replace(/`[^`]*`/g, (code) => code.replace(/[[\]()#<]/g, " ")) }));

// GitHub's anchor for a heading: its text without markup, lower case, with
// everything but letters, digits, `_`, `-` and spaces dropped and each space
// a `-`. A repeated heading gets `-1`, `-2` and so on.
export const slug = (heading) =>
  heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");

const ATX = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const SETEXT = /^ {0,3}(=+|-+)\s*$/;
// A line a Setext underline cannot make a heading of.
const NOT_TITLE = /^\s*($|[#>|<]|[-*+]\s|\d+[.)]\s)/;

export const anchors = (text) => {
  const seen = new Map();
  const found = new Set();
  const lines = lined(text);
  for (const [i, { raw, code }] of lines.entries()) {
    if (code) continue;
    const before = lines[i - 1];
    const heading =
      raw.match(ATX)?.[1] ??
      (SETEXT.test(raw) && before && !before.code && !NOT_TITLE.test(before.raw) ? before.raw.trim() : undefined);
    if (heading !== undefined) {
      const base = slug(heading);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      found.add(n ? `${base}-${n}` : base);
    }
    for (const [, id] of raw.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) found.add(id);
  }
  return found;
};

// Anything shaped like a marker, and the one form a marker may take.
const MARKER = /<!--\s*owner-excerpt/;
const LINE = /^<!-- owner-excerpt:(start|end) (\S+) -->$/;
const ID = /^[a-z0-9-]+$/;

const IDENTITY = /\b(?:user|group|serviceAccount):[\w.%+-]+@|[\w.%+-]+@[^\s"'`<>]*\.iam\.gserviceaccount\.com/;

// The files that must say which CLI version is pinned.
export const PIN_STATED = ["README.md", "docs/DEVELOPMENT_SETUP.md"];
const STATED = /pins `@blossm\/cli` to exactly\s+`([^`]+)`/g;

// Findings for the CLI pin, from the text of package.json, package-lock.json and
// each Markdown file by its path.
export const pinFindings = ({ manifest, lock, docs, stated = PIN_STATED }) => {
  const found = [];
  const fail = (key, file, message) => found.push({ key: `${key} ${file}`, path: file, message });
  let pinned;
  try {
    pinned = JSON.parse(manifest).dependencies?.["@blossm/cli"];
  } catch {}
  if (!/^\d+\.\d+\.\d+$/.test(pinned ?? "")) {
    fail("pin-manifest", "package.json", "package.json does not pin @blossm/cli to one exact version");
    return found;
  }
  let lockedVersion;
  try {
    lockedVersion = JSON.parse(lock)?.packages?.["node_modules/@blossm/cli"]?.version;
  } catch {}
  if (lockedVersion !== pinned)
    fail("pin-lock", "package-lock.json", `package-lock.json holds ${lockedVersion ?? "nothing"} for @blossm/cli@${pinned}, which package.json pins`);
  for (const file of stated)
    if (!docs[file]?.match(STATED))
      fail("pin-unstated", file, `${file} does not say "pins \`@blossm/cli\` to exactly \`${pinned}\`"`);
  for (const [file, text] of Object.entries(docs))
    for (const [, said] of (text ?? "").matchAll(STATED))
      if (said !== pinned) fail(`pin-stated ${said}`, file, `${file} says @blossm/cli ${said}; package.json pins ${pinned}`);
  return found;
};

export const check = (root) => {
  const findings = [];
  const fail = (key, file, message) => findings.push({ key: `${key} ${file}`, path: file, message });
  const files = markdownFiles(root);
  const cache = new Map();
  const anchorsOf = (file) => {
    if (!cache.has(file)) cache.set(file, anchors(fs.readFileSync(path.join(root, file), "utf8")));
    return cache.get(file);
  };
  let links = 0;
  let blocks = 0;
  const ids = new Map();

  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    let open;
    for (const { line, text: content } of prose(text)) {
      const where = `${file}:${line}`;
      const definition = content.match(/^ {0,3}\[[^\]]+\]:\s*<?([^\s>]+)>?/);
      const targets = [
        ...[...content.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
        ...(definition ? [definition[1]] : []),
      ];
      for (const target of targets) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        links++;
        const [rawPath, anchor] = target.split("#");
        const linked = rawPath
          ? path.normalize(path.join(path.dirname(file), decodeURIComponent(rawPath)))
          : file;
        if (linked.startsWith("..") || !fs.existsSync(path.join(root, linked))) {
          fail(`missing-file ${target}`, file, `${where} links to ${target}, which is not there`);
          continue;
        }
        if (anchor !== undefined && (!linked.endsWith(".md") || !anchorsOf(linked).has(decodeURIComponent(anchor))))
          fail(`missing-anchor ${target}`, file, `${where} links to ${target}, but ${linked} has no such heading`);
      }
    }

    // Markers are read on every line. An exact marker line inside a fence
    // fails. A marker-shaped comment that is not exactly a marker fails
    // outside fences; inside a fence it is example text and is not read as
    // a marker.
    for (const { line, raw, code } of lined(text)) {
      const where = `${file}:${line}`;
      if (IDENTITY.test(raw))
        fail(`identity ${line}`, file, `${where} names a concrete IAM identity; use a placeholder such as <BUILD_IDENTITY>`);
      const marker = raw.match(LINE);
      if (!marker) {
        if (!code && MARKER.test(raw.replace(/`[^`]*`/g, "")))
          fail(`excerpt-line ${raw.trim()}`, file, `${where} has an owner-excerpt marker that is not exactly a line of its own`);
        continue;
      }
      const [, side, id] = marker;
      if (code) {
        fail(`excerpt-fenced ${id}`, file, `${where} has owner-excerpt ${id} inside fenced code`);
        continue;
      }
      if (side === "start") {
        if (open) fail(`excerpt-nested ${id}`, file, `${where} opens owner-excerpt ${id} inside ${open.id}`);
        else if (!ID.test(id)) fail(`excerpt-id ${id}`, file, `${where} owner-excerpt id ${id} is not lower-case letters, digits and dashes`);
        else if (ids.has(id)) fail(`excerpt-twice ${id}`, file, `${where} owner-excerpt ${id} is already used at ${ids.get(id)}`);
        else {
          ids.set(id, where);
          open = { id, where };
        }
      } else if (!open || open.id !== id)
        fail(`excerpt-end ${id}`, file, `${where} closes owner-excerpt ${id}, which is not the one open`);
      else {
        blocks++;
        open = undefined;
      }
    }
    if (open) fail(`excerpt-open ${open.id}`, file, `${open.where} opens owner-excerpt ${open.id} and never closes it`);
  }

  const read = (file) => (fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), "utf8") : undefined);
  for (const finding of pinFindings({
    manifest: read("package.json"),
    lock: read("package-lock.json"),
    docs: Object.fromEntries(files.map((file) => [file, read(file)])),
  }))
    findings.push(finding);

  return {
    findings,
    notes: [`${links} relative links and ${blocks} owner-excerpt blocks in ${files.length} Markdown files`],
  };
};

if (import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exit(report({ name: "check-docs", ...check(REPO) }));
