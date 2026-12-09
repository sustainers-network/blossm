import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { model } from "../architecture/model.mjs";
import { page } from "../architecture/build.mjs";
import { unsafe, unsafeOutside } from "../architecture/safety.mjs";

const THING = "services/a/domains/thing";
const MAKE = `${THING}/commands/make`;
const row = (id, dir, more = "") =>
  [
    `### ${id}`,
    "",
    `- Procedure: \`${dir}\``,
    more,
    "- Caller: anyone.",
    "- Input: none.",
    "- Result: 202.",
    "- Failure: none.",
    "- Tests: ASSUMED",
    "- Assumed: everything.",
    "- Risks: none.",
    "",
  ]
    .filter((line) => line !== more || more)
    .join("\n");
const COMMAND_PARTS =
  "- Preconditions: none.\n- Events: none.\n- Timing: none.\n- Idempotency: none.\n- Concurrency: none.";
const DOC = [
  "# Behaviour",
  "",
  row("C.a.thing.make", MAKE, `- Route: \`${THING}/command_gateway#make\`\n${COMMAND_PARTS}`),
  row("S.a.thing", `${THING}/event_store`),
  row("P.thing.things", "views/stores/things/projection"),
  row("V.thing.things", "views/stores/things/view_store"),
].join("\n");

// A small network, in a git checkout of its own: a gateway routes to a
// command, the command writes an event to its store, a projection runs on
// that event and writes a view store. `files` replaces or adds files, a null
// removes one, and `after` runs once everything is committed to the index.
const network = (files = {}, after = () => {}) => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "architecture-"))
  );
  const as = (n) => `runtimeServiceAccounts:\n  development: identity-${n}\n`;
  const all = {
    [`${THING}/command_gateway/blossm.yaml`]: `procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: make\n    protection: none\n${as(1)}`,
    [`${MAKE}/blossm.yaml`]: `procedure: command\nname: make\ndomain: thing\nservice: a\nroot: true\npayload:\n  colour:\n    type: string\ntesting:\n  steps:\n    - payload:\n        colour: pink\n      response:\n        receipt:\n          thing: some-root\n${as(2)}`,
    [`${MAKE}/main.js`]:
      'import helper from "./helper.js";\nexport default async ({ payload }) => ({\n  events: [{ action: "make", root: helper(), payload: { colour: payload.colour } }],\n});\n',
    [`${MAKE}/helper.js`]: 'export default () => "a < b && c";\n',
    [`${MAKE}/test/main.js`]: "// not source\n",
    [`${THING}/event_store/blossm.yaml`]: `procedure: event-store\ndomain: thing\nservice: a\nactions:\n  - make\nschema:\n  colour: String\n${as(3)}`,
    [`${THING}/event_store/handlers.js`]:
      "export default { make: (state, payload) => ({ ...state, ...payload }) };\n",
    "views/stores/things/projection/blossm.yaml": `procedure: projection\nname: things\ncontext: thing\nevents:\n  - domain: thing\n    service: a\n    actions:\n      - make\n${as(4)}`,
    "views/stores/things/projection/handlers.js": "export default {};\n",
    "views/stores/things/view_store/blossm.yaml": `procedure: view-store\nname: things\ncontext: thing\n${as(5)}`,
    // Another network's core is asked through its gateways, so no call to a
    // procedure of this one is added that this network does not have.
    "config.yaml":
      "core:\n  network: other.network\nvendors:\n  cloud:\n    gcp:\n      projects:\n        development: fixture-project-1234\n",
    "docs/CORE_AUTH_BEHAVIOUR.md": DOC,
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    if (text === null) continue;
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "-A"], { cwd: root });
  after(root);
  return root;
};
const edgeIds = (data) => data.edges.map((e) => e.id);

test("every procedure is one component, in the part of the network it belongs to", () => {
  const { data, findings } = model(network());
  assert.deepEqual(findings, []);
  assert.deepEqual(
    data.components.map((c) => [c.id, c.group]),
    [
      ["C.a.thing.make", "a/thing"],
      ["P.thing.things", "views/thing"],
      ["S.a.thing", "a/thing"],
      ["V.thing.things", "views/thing"],
      ["command-gateway.a.thing", "a/thing"],
    ]
  );
});

test("edges come from the route list, the callee rule, the emitted events and the event rules", () => {
  const { data } = model(network());
  assert.deepEqual(edgeIds(data), [
    "calls:C.a.thing.make>S.a.thing",
    "reads:P.thing.things>S.a.thing",
    "routes:command-gateway.a.thing>C.a.thing.make",
    "subscribes:S.a.thing>P.thing.things",
    "writes:C.a.thing.make>S.a.thing",
    "writes:P.thing.things>V.thing.things",
  ]);
  const writes = data.edges.find((e) => e.id == "writes:C.a.thing.make>S.a.thing");
  assert.deepEqual(writes.actions, ["make"]);
  assert.equal(writes.evidence[0].file, `${MAKE}/main.js`);
  assert.equal(data.edges.find((e) => e.type == "subscribes").mode, "pubsub");
  assert.deepEqual(data.contracts["C.a.thing.make"].emits, [
    { action: "make", store: "S.a.thing" },
  ]);
});

test("a procedure's root requirement is part of its input", () => {
  const { data } = model(network());
  assert.equal(data.contracts["C.a.thing.make"].root, true);
  assert.equal("root" in data.contracts["S.a.thing"], false);
});

test("a route keeps its key, root and vouched policy", () => {
  const { data, findings } = model(
    network({
      [`${THING}/command_gateway/blossm.yaml`]:
        "procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: make\n    protection: none\n    key: challenge\n    root: true\n    vouched: true\nruntimeServiceAccounts:\n  development: identity-1\n",
    })
  );
  assert.deepEqual(findings, []);
  assert.deepEqual(data.contracts["command-gateway.a.thing"].routes, [
    {
      name: "make",
      target: "C.a.thing.make",
      protection: "none",
      key: "challenge",
      root: true,
      vouched: true,
    },
  ]);
});

test("a tested answer is shown as its shape, never its values", () => {
  const { data } = model(network());
  assert.deepEqual(data.contracts["C.a.thing.make"].responseShapes, [
    { receipt: { thing: "string" } },
  ]);
  assert.ok(!JSON.stringify(data).includes("some-root"));
});

test("source is the file's own bytes, with what it imports beside it and no tests", () => {
  const root = network();
  const { data } = model(root);
  assert.deepEqual(
    data.components.find((c) => c.id == "C.a.thing.make").sources,
    [`${MAKE}/helper.js`, `${MAKE}/main.js`]
  );
  for (const [file, source] of Object.entries(data.sources))
    assert.equal(source.raw, fs.readFileSync(path.join(root, file), "utf8"));
  // Highlighting escapes what would otherwise be markup.
  assert.match(data.sources[`${MAKE}/helper.js`].html, /a &lt; b &amp;&amp; c/);
});

test("a file git does not track is refused, not shown", () => {
  const { data, findings } = model(
    network({}, (root) =>
      fs.writeFileSync(path.join(root, MAKE, "helper.js"), "export default 1;\n")
    )
  );
  // Changed after it was added is still tracked: only a new file is not.
  assert.deepEqual(findings, []);
  const untracked = model(
    network({ [`${MAKE}/helper.js`]: null }, (root) =>
      fs.writeFileSync(path.join(root, MAKE, "helper.js"), "export default 1;\n")
    )
  );
  assert.deepEqual(untracked.findings, [
    `${MAKE}/helper.js: is not tracked by git, so it is not shown`,
  ]);
  assert.equal(untracked.data.sources[`${MAKE}/helper.js`], undefined);
  assert.ok(data.sources[`${MAKE}/helper.js`]);
});

test("a link is refused, whatever it points at", () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-out-"));
  fs.writeFileSync(path.join(outside, "secret.js"), "export default 1;\n");
  const linked = (target) =>
    model(
      network({ [`${MAKE}/helper.js`]: null }, (root) => {
        fs.symlinkSync(target(root), path.join(root, MAKE, "helper.js"));
        execFileSync("git", ["add", "-A"], { cwd: root });
      })
    );
  for (const target of [
    () => path.join(outside, "secret.js"),
    (root) => path.join(root, MAKE, "main.js"),
  ]) {
    const { data, findings } = linked(target);
    assert.deepEqual(findings, [
      `${MAKE}/helper.js: is a link or not a file, so it is not shown`,
    ]);
    assert.equal(data.sources[`${MAKE}/helper.js`], undefined);
  }
});

test("a procedure directory reached through a link is refused", () => {
  const { findings } = model(
    network({}, (root) => {
      fs.renameSync(path.join(root, MAKE), path.join(root, "elsewhere"));
      fs.symlinkSync(path.join(root, "elsewhere"), path.join(root, MAKE));
    })
  );
  assert.ok(
    findings.some((f) => /is reached through a link out of its directory|is not tracked by git/.test(f)),
    findings.join("\n")
  );
});

test("a missing entry file fails the build", () => {
  const { findings } = model(network({ [`${MAKE}/main.js`]: null }));
  assert.ok(findings.includes(`${MAKE}: command has no main.js`), findings.join("\n"));
});

test("an import that leaves the procedure, names a test or is not there fails the build", () => {
  for (const [specifier, why] of [
    ["../../event_store/handlers.js", "from outside its procedure"],
    ["./test/main.js", "a test file"],
    ["./gone.js", "which is not there"],
  ]) {
    const { findings } = model(
      network({
        [`${MAKE}/helper.js`]: `import x from "${specifier}";\nexport default () => x;\n`,
      })
    );
    assert.deepEqual(findings, [
      `${MAKE}/helper.js: imports ${specifier}, ${why}`,
    ]);
  }
});

test("an emitted action its store does not declare fails the build and is not drawn", () => {
  const { data, findings } = model(
    network({
      [`${MAKE}/main.js`]:
        'export default async () => ({\n  events: [{ action: "break", root: "r" }],\n});\n',
    })
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0], /emits `break` to .*event_store, which does not declare that action/);
  assert.ok(!edgeIds(data).includes("writes:C.a.thing.make>S.a.thing"));
  assert.deepEqual(data.contracts["C.a.thing.make"].emits, []);
});

test("a subscribed action its store does not declare fails the build and is not drawn", () => {
  const { data, findings } = model(
    network({
      "views/stores/things/projection/blossm.yaml":
        "procedure: projection\nname: things\ncontext: thing\nevents:\n  - domain: thing\n    service: a\n    actions:\n      - unmake\nruntimeServiceAccounts:\n  development: identity-4\n",
    })
  );
  assert.deepEqual(findings, [
    "views/stores/things/projection: events[0].actions[0] is not an action of the thing.a event store: unmake.",
  ]);
  assert.ok(!data.edges.some((e) => e.type == "subscribes"));
});

test("the behaviour document has to be there, with one row to a procedure", () => {
  const missing = model(network({ "docs/CORE_AUTH_BEHAVIOUR.md": null }));
  assert.deepEqual(missing.findings, [
    "docs/CORE_AUTH_BEHAVIOUR.md does not exist",
  ]);
  const twice = model(
    network({
      "docs/CORE_AUTH_BEHAVIOUR.md": `${DOC}\n${row("S.a.thing", `${THING}/event_store`)}`,
    })
  );
  assert.ok(twice.findings.includes("two rows are called S.a.thing"), twice.findings.join("\n"));
  const stray = model(
    network({
      "docs/CORE_AUTH_BEHAVIOUR.md": `${DOC}\n${row("S.a.gone", `${THING}/gone`)}`,
    })
  );
  assert.ok(
    stray.findings.some((f) => /S\.a\.gone: names the procedure .*gone, which does not exist here/.test(f)),
    stray.findings.join("\n")
  );
});

test("a route with no procedure behind it fails the build", () => {
  const { findings } = model(
    network({
      [`${THING}/command_gateway/blossm.yaml`]:
        "procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: gone\n    protection: none\nruntimeServiceAccounts:\n  development: identity-1\n",
    })
  );
  assert.ok(
    findings.some((f) => /routes command `gone`.*but no such procedure exists/.test(f)),
    findings.join("\n")
  );
});

test("a source file that holds credential material fails the build and is not shown", () => {
  for (const [text, why] of [
    ['export default () => "someone@example.com";\n', "holds an email or service account address"],
    ['export default () => "-----BEGIN PRIVATE KEY-----";\n', "holds a private key"],
  ]) {
    const { data, findings } = model(network({ [`${MAKE}/helper.js`]: text }));
    assert.deepEqual(findings, [
      `${MAKE}/helper.js: line 1 ${why}, so it cannot be shown. Correct the file.`,
    ]);
    assert.equal(data.sources[`${MAKE}/helper.js`], undefined);
  }
});

test("a secret's name and a vendor's host are shown in the code that holds them and nowhere else", () => {
  const helper =
    'export default (deps) => [deps.secret("payments-live-key"), "smtp.vendor.com"];\n';
  const shown = model(network({ [`${MAKE}/helper.js`]: helper }));
  assert.deepEqual(shown.findings, []);
  assert.equal(shown.data.sources[`${MAKE}/helper.js`].raw, helper);
  assert.ok(shown.denied.includes("payments-live-key"));
  assert.doesNotThrow(() => page(shown.data, shown.denied));

  // The same name as a payload field would put it in a contract.
  const leaked = model(
    network({
      [`${MAKE}/helper.js`]: helper,
      [`${MAKE}/blossm.yaml`]:
        "procedure: command\nname: make\ndomain: thing\nservice: a\npayload:\n  payments-live-key:\n    type: string\nruntimeServiceAccounts:\n  development: identity-2\n",
    })
  );
  assert.throws(
    () => page(leaked.data, leaked.denied),
    /outside its source files the page line \d+ holds the name of a secret or of a cloud resource/
  );
});

test("outside source, hosts, this deployment's names and absolute paths are refused", () => {
  const root = network();
  const withResult = (text) => {
    const { data, denied } = model(root);
    data.contracts["C.a.thing.make"].behaviour.parts.Result = text;
    return () => page(data, denied);
  };
  assert.doesNotThrow(withResult("mailed, as to someone at example.com"));
  assert.throws(withResult("sent through smtp.vendor.com"), /holds a host name/);
  assert.throws(withResult("in fixture-project-1234"), /holds the name of a secret or of a cloud resource/);
  assert.throws(withResult(`kept at ${["", "var", "data", "x"].join("/")}`), /holds an absolute path/);
  assert.throws(withResult("mailed to someone@example.com"), /holds an email/);
});

test("what is out of scope is drawn and its source is left out", () => {
  const { data } = model(
    network({
      "services/wallet/domains/coin/event_store/blossm.yaml":
        "procedure: event-store\ndomain: coin\nservice: wallet\n",
      "services/wallet/domains/coin/event_store/handlers.js": "export default {};\n",
    })
  );
  const store = data.components.find((c) => c.id == "S.wallet.coin");
  assert.equal(store.scope, "out");
  assert.deepEqual(store.sources, []);
  assert.ok(!data.layouts.atlas.nodes["wallet/coin"]);
  assert.ok(data.layouts["atlas-all"].nodes["wallet/coin"]);
});

test("the safety rules refuse credentials, addresses and local paths, and allow what only looks like them", () => {
  for (const text of [
    "-----BEGIN PRIVATE KEY-----",
    "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJzb21lb25lIn0.sig",
    "someone@example.com",
    "robot@project.iam.gserviceaccount.com",
    "https://example.com/path",
    "postgres://user@host/db",
    "203.0.113.7",
    "0x52908400098527886E0F7030069857D2E4169EE7",
    ["", "Users", "someone", "code"].join("/"),
    "runtimeServiceAccounts:",
  ]) {
    assert.ok(unsafe(text), text);
    assert.ok(unsafeOutside(text), text);
  }
  for (const text of [
    'import errors from "@blossm/errors";',
    "fetch(`http://${process.env.MAIN_CONTAINER_NAME}`)",
    "@blossm/cli 0.0.1993",
    "a@b",
    "session.save answers 202 from main.js, see RISKS.md",
  ]) {
    assert.equal(unsafe(text), undefined, text);
    assert.equal(unsafeOutside(text), undefined, text);
  }
});

test("the page is the same for the same source, runs only its own script, and cannot be ended by its data", () => {
  const root = network();
  const html = page(model(root).data);
  assert.equal(page(model(root).data), html);
  assert.match(
    html,
    /default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'/
  );
  const [, json] = html.match(/id="architecture-data">([\s\S]*?)<\/script>/);
  assert.ok(!/[<>&]/.test(json));
  assert.equal(JSON.parse(json).schemaVersion, 1);
});
