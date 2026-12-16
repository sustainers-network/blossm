// Fails when this repository's Markdown points at something that is not
// there, or says a CLI version the manifest does not pin:
//   - a relative link whose file or directory does not exist;
//   - a link's `#anchor` that is no heading (GitHub's slug) or `id` of the
//     file it points at;
//   - an owner-excerpt marker that is not a line of its own, exactly
//       <!-- owner-excerpt:start <id> -->
//       <!-- owner-excerpt:end <id> -->
//     and a block that is not closed, is nested, or has an id used before.
//     A block is the lines between the two, and is what another
//     repository's guide quotes word for word;
//   - a CLI pin that disagrees: package.json's exact `@blossm/cli`, the
//     version yarn.lock holds for it, and every "pins `@blossm/cli` to
//     exactly `<version>`" in the docs must be one version, and each file
//     in PIN_STATED must say it.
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

// The lines outside fenced code, each with its line number. Inline code is
// blanked, so that a link or heading written as code is not read as one.
const prose = (text) => {
  const lines = [];
  let fence;
  text.split("\n").forEach((line, i) => {
    const opener = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      if (opener && opener[1][0] === fence[0] && opener[1].length >= fence.length) fence = undefined;
    } else if (opener) fence = opener[1];
    else lines.push({ line: i + 1, text: line.replace(/`[^`]*`/g, (code) => code.replace(/[[\]()#]/g, " ")) });
  });
  return lines;
};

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

export const anchors = (text) => {
  const seen = new Map();
  const found = new Set();
  const raw = text.split("\n");
  for (const { line } of prose(text)) {
    const heading = raw[line - 1].match(/^#{1,6}\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const base = slug(heading[1]);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      found.add(n ? `${base}-${n}` : base);
    }
    for (const [, id] of raw[line - 1].matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) found.add(id);
  }
  return found;
};

const MARKER = /owner-excerpt:(start|end)/;
const LINE = /^<!-- owner-excerpt:(start|end) (\S+) -->$/;
const ID = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

// The files that must say which CLI version is pinned.
export const PIN_STATED = ["README.md", "docs/DEVELOPMENT_SETUP.md"];
const STATED = /pins `@blossm\/cli` to exactly\s+`([^`]+)`/g;

// Findings for the CLI pin, from the text of package.json, yarn.lock and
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
  const entry = (lock ?? "").match(new RegExp(`^"?@blossm/cli@${pinned.replace(/\./g, "\\.")}"?:\\n\\s+version "([^"]+)"`, "m"));
  if (entry?.[1] !== pinned)
    fail("pin-lock", "yarn.lock", `yarn.lock holds ${entry?.[1] ?? "nothing"} for @blossm/cli@${pinned}, which package.json pins`);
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
      for (const [, target] of content.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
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

      const marker = MARKER.test(content) && content.match(LINE);
      if (MARKER.test(content) && (!marker || content.match(/owner-excerpt:/g).length > 1)) {
        fail(`excerpt-line ${content.trim()}`, file, `${where} has an owner-excerpt marker that is not a line of its own`);
        continue;
      }
      const start = marker?.[1] === "start" && marker.slice(1);
      const end = marker?.[1] === "end" && marker.slice(1);
      if (start) {
        const id = start[1];
        if (open) fail(`excerpt-nested ${id}`, file, `${where} opens owner-excerpt ${id} inside ${open.id}`);
        else if (!ID.test(id)) fail(`excerpt-id ${id}`, file, `${where} owner-excerpt id ${id} is not lower-case words joined by . or -`);
        else if (ids.has(id)) fail(`excerpt-twice ${id}`, file, `${where} owner-excerpt ${id} is already used at ${ids.get(id)}`);
        else {
          ids.set(id, where);
          open = { id, where };
        }
      }
      if (end) {
        if (!open || open.id !== end[1])
          fail(`excerpt-end ${end[1]}`, file, `${where} closes owner-excerpt ${end[1]}, which is not the one open`);
        else {
          blocks++;
          open = undefined;
        }
      }
    }
    if (open) fail(`excerpt-open ${open.id}`, file, `${open.where} opens owner-excerpt ${open.id} and never closes it`);
  }

  const read = (file) => (fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), "utf8") : undefined);
  for (const finding of pinFindings({
    manifest: read("package.json"),
    lock: read("yarn.lock"),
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
