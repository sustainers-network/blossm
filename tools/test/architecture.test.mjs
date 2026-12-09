import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { model } from "../architecture/model.mjs";
import { page } from "../architecture/build.mjs";
import { unsafe } from "../architecture/safety.mjs";

// A small network: a gateway routes to a command, the command writes an event
// to its store, a projection runs on that event and writes a view store.
const network = (files = {}) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "architecture-"));
  const all = {
    "services/a/domains/thing/command_gateway/blossm.yaml":
      "procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: make\n    protection: none\n",
    "services/a/domains/thing/commands/make/blossm.yaml":
      "procedure: command\nname: make\ndomain: thing\nservice: a\npayload:\n  colour:\n    type: string\ntesting:\n  steps:\n    - payload:\n        colour: pink\n      response:\n        receipt:\n          thing: some-root\n",
    "services/a/domains/thing/commands/make/main.js":
      'import helper from "./helper.js";\nexport default async ({ payload }) => ({\n  events: [{ action: "make", root: helper(), payload: { colour: payload.colour } }],\n});\n',
    "services/a/domains/thing/commands/make/helper.js":
      'export default () => "a < b && c";\n',
    "services/a/domains/thing/commands/make/test/main.js": "// not source\n",
    "services/a/domains/thing/event_store/blossm.yaml":
      "procedure: event-store\ndomain: thing\nservice: a\nactions:\n  - make\nschema:\n  colour: String\n",
    "services/a/domains/thing/event_store/handlers.js":
      "export default { make: (state, payload) => ({ ...state, ...payload }) };\n",
    "views/stores/things/projection/blossm.yaml":
      "procedure: projection\nname: things\ncontext: thing\nevents:\n  - domain: thing\n    service: a\n    actions:\n      - make\n",
    "views/stores/things/projection/handlers.js": "export default {};\n",
    "views/stores/things/view_store/blossm.yaml":
      "procedure: view-store\nname: things\ncontext: thing\n",
    // Another network's core is asked through its gateways, so no call to a
    // procedure of this one is added that this network does not have.
    "config.yaml": "core:\n  network: other.network\n",
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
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
  assert.equal(writes.evidence[0].file, "services/a/domains/thing/commands/make/main.js");
  const delivered = data.edges.find((e) => e.type == "subscribes");
  assert.equal(delivered.mode, "pubsub");
  assert.deepEqual(data.contracts["C.a.thing.make"].emits, [
    { action: "make", store: "S.a.thing" },
  ]);
  assert.deepEqual(data.contracts["command-gateway.a.thing"].routes, [
    { name: "make", target: "C.a.thing.make", protection: "none" },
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
  const dir = "services/a/domains/thing/commands/make";
  assert.deepEqual(data.components.find((c) => c.id == "C.a.thing.make").sources, [
    `${dir}/helper.js`,
    `${dir}/main.js`,
  ]);
  for (const [file, source] of Object.entries(data.sources))
    assert.equal(source.raw, fs.readFileSync(path.join(root, file), "utf8"));
  // Highlighting escapes what would otherwise be markup.
  assert.match(data.sources[`${dir}/helper.js`].html, /a &lt; b &amp;&amp; c/);
});

test("a route with no procedure behind it fails the build", () => {
  const { findings } = model(
    network({
      "services/a/domains/thing/command_gateway/blossm.yaml":
        "procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: gone\n    protection: none\n",
    })
  );
  assert.deepEqual(findings, [
    "services/a/domains/thing/command_gateway: route `gone` has no procedure behind it",
  ]);
});

test("two procedures with one id fail the build", () => {
  const { findings } = model(
    network({
      "elsewhere/blossm.yaml": "procedure: event-store\ndomain: thing\nservice: a\n",
    })
  );
  assert.equal(findings.length, 1);
  assert.match(findings[0], /a second procedure with the id S\.a\.thing/);
});

test("a source file that holds an address fails the build and is not shown", () => {
  const file = "services/a/domains/thing/commands/make/helper.js";
  const { data, findings } = model(
    network({ [file]: 'export default () => "someone@example.com";\n' })
  );
  assert.deepEqual(findings, [
    `${file}: line 1 holds an email or service account address, so it cannot be shown. Correct the file.`,
  ]);
  assert.equal(data.sources[file], undefined);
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
  ])
    assert.ok(unsafe(text), text);
  for (const text of [
    'import errors from "@blossm/errors";',
    "fetch(`http://${process.env.MAIN_CONTAINER_NAME}`)",
    "@blossm/cli 0.0.1993",
    "a@b",
  ])
    assert.equal(unsafe(text), undefined, text);
});

test("the page is the same for the same source, runs only its own script, and is scanned whole", () => {
  const root = network();
  const html = page(model(root).data);
  assert.equal(page(model(root).data), html);
  assert.match(html, /default-src 'none'; style-src 'sha256-[^']+'; script-src 'sha256-[^']+'/);
  // Nothing in the data can end the element it is carried in.
  const [, json] = html.match(/id="architecture-data">([\s\S]*?)<\/script>/);
  assert.ok(!/[<>&]/.test(json));
  assert.equal(JSON.parse(json).schemaVersion, 1);
  // The finished page is scanned too, whatever part of the data it came from.
  const { data } = model(root);
  data.contracts["C.a.thing.make"].behaviour = {
    file: "doc.md",
    parts: { Result: "mailed to someone@example.com" },
    risks: [],
  };
  assert.throws(() => page(data), /the finished page line \d+ holds an email/);
});
