// Builds the architecture site: one self-contained page made from the source
// that defines the system.
//
//   node tools/architecture/build.mjs           write build/architecture/index.html and print where it is
//   node tools/architecture/build.mjs --check   build in memory, write nothing, fail on anything untrue or unsafe
//   node tools/architecture/build.mjs --serve   build, then serve the page on this computer only
//
// The page makes no network calls and is not committed: every build is of the
// checkout it runs in.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { model } from "./model.mjs";
import { unsafe, unsafeOutside } from "./safety.mjs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const REPO = fileURLToPath(new URL("../..", import.meta.url));
export const OUTPUT = "build/architecture/index.html";

// JSON that cannot end the script element it is put in.
const embed = (data) =>
  JSON.stringify(data).replace(
    /[<>&\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
const unembed = (text) =>
  text.replace(/\\u(003c|003e|0026)/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );

const hash = (text) =>
  `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

// The page for a model. Throws when it holds something that may not be shown:
// everything but the source bodies is held to the stricter rule, and the
// finished page as a whole to the rule for source. `denied` is the model's
// list of names that belong in shown source only.
export const page = (data, denied = []) => {
  const read = (name) => fs.readFileSync(path.join(HERE, name), "utf8");
  const [style, script, json] = [read("style.css"), read("app.js"), embed(data)];
  // Only this page's own style and script may run, and nothing may be fetched.
  const policy = [
    "default-src 'none'",
    `style-src ${hash(style)}`,
    `script-src ${hash(script)}`,
    "img-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  const outside = [
    JSON.stringify({ ...data, sources: Object.keys(data.sources) }, null, 1),
    read("page.html"),
    style,
    script,
  ];
  for (const text of outside) {
    const reason = unsafeOutside(text, denied);
    if (reason) throw new Error(`outside its source files the page ${reason}`);
  }
  const html = read("page.html")
    .replace("{{policy}}", () => policy)
    .replace("{{style}}", () => style)
    .replace("{{data}}", () => json)
    .replace("{{script}}", () => script);
  const reason = unsafe(unembed(html));
  if (reason) throw new Error(`the finished page ${reason}`);
  return html;
};

export const build = (root = REPO) => {
  const { data, findings, denied } = model(root);
  let html;
  try {
    html = page(data, denied);
  } catch (e) {
    findings.push(e.message);
  }
  return { data, findings, html };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const flags = process.argv.slice(2);
  const unknown = flags.find((f) => !["--check", "--serve"].includes(f));
  if (unknown) {
    console.error(`architecture does not take ${unknown}`);
    process.exit(1);
  }
  const { data, findings, html } = build();
  // The same source has to give the same page, byte for byte.
  if (html && build().html !== html)
    findings.push("two builds of the same source differ");
  for (const finding of findings) console.error(`FAIL ${finding}`);
  console.log(
    `architecture: ${findings.length} failing, ${data.components.length} procedures, ` +
      `${data.edges.length} edges, ${Object.keys(data.sources).length} source files`
  );
  if (findings.length) process.exit(1);
  if (!flags.includes("--check")) {
    const file = path.join(REPO, OUTPUT);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, html);
    console.log(`${(Buffer.byteLength(html) / 1e6).toFixed(1)} MB`);
    console.log(pathToFileURL(file).href);
    if (flags.includes("--serve"))
      http
        .createServer((_req, res) => {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          res.end(html);
        })
        .listen(0, "127.0.0.1", function () {
          console.log(`http://127.0.0.1:${this.address().port}/`);
        });
  }
}
