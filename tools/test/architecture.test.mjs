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

// The first page's words for the small network below. `change` alters it.
const GUIDE = "docs/architecture/guide.yaml";
const guide = (change = (g) => g) =>
  JSON.stringify(
    change({
      intro: "What it is.",
      next: { what: "a", shape: "b", keeps: "c", follow: "d" },
      person: "Someone.",
      request: [
        { kind: "command-gateway", text: "The door." },
        { kind: "command", text: "Decides." },
        { kind: "event-store", text: "Keeps events." },
      ],
      ways: [
        {
          title: "Read a list",
          steps: [
            { kind: "projection", text: "Makes rows." },
            { kind: "view-store", text: "Keeps rows." },
          ],
        },
      ],
      groups: [
        {
          title: "Things",
          text: "First.",
          domains: [
            { id: "a/thing", text: "A thing." },
            { id: "views/thing", text: "Things to read." },
          ],
        },
      ],
      exceptions: [
        { on: "views/thing", rule: "event-store", text: "Keeps no events." },
        { on: "command-gateway.a.thing#make", rule: "token", text: "The route make reads no token." },
      ],
    })
  );

// A journey through the small network below, proved by a scenario of one
// step. `change` alters it.
const JOURNEYS = "docs/architecture/journeys.yaml";
const SCENARIO = "tools/e2e/scenarios/1_things.mjs";
const HOPS = [
  { external: "person", to: "command-gateway.a.thing", waitsFor: "response" },
  { edge: "routes:command-gateway.a.thing>C.a.thing.make", waitsFor: "response" },
  [
    { edge: "writes:C.a.thing.make>S.a.thing", actions: ["make"], waitsFor: "commit", why: "It is kept.", focus: 'action: "make"' },
    { edge: "subscribes:S.a.thing>P.thing.things", waitsFor: "nothing", condition: "it was kept" },
  ],
  { external: "person", from: "command-gateway.a.thing" },
];
const journeys = (change = (j) => j) =>
  JSON.stringify({
    version: 1,
    journeys: [
      change({
        id: "make-a-thing",
        title: "Make a thing",
        wants: "A thing.",
        ends: "There is one.",
        scenario: SCENARIO,
        steps: [{ label: "makes one", hops: HOPS }],
      }),
    ],
  });
const journeyed = (change, files = {}) =>
  network({
    [SCENARIO]: 'export default async ({ step }) => {\n  await step("makes one", async () => {});\n  await step("twice", async () => {});\n  await step("twice", async () => {});\n};\n',
    [JOURNEYS]: journeys(change),
    ...files,
  });
const hops = (change) => (j) => ({ ...j, steps: [{ ...j.steps[0], hops: change(HOPS.flat()) }] });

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
    [GUIDE]: guide(),
    [JOURNEYS]: "version: 1\njourneys: []\n",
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

test("an event written out inside a call to another command is listed as handed on, and no write is drawn", () => {
  const { data, findings } = model(
    network({
      [`${MAKE}/main.js`]:
        'export default async ({ commandFn }) => {\n  await commandFn({\n    name: "keep",\n    options: { events: [{ action: "make", root: "r", payload: {} }] },\n  });\n  return { events: [{ action: "make", root: "s", payload: { colour: "pink" } }] };\n};\n',
      [`${MAKE}/helper.js`]: null,
    })
  );
  assert.deepEqual(findings, []);
  assert.deepEqual(data.contracts["C.a.thing.make"].carries, [{ action: "make", store: "S.a.thing" }]);
  assert.deepEqual(data.contracts["C.a.thing.make"].emits, [{ action: "make", store: "S.a.thing" }]);
  const only = model(
    network({
      [`${MAKE}/main.js`]:
        'export default async ({ commandFn }) =>\n  commandFn({ name: "keep", options: { events: [{ action: "make", root: "r", payload: {} }] } });\n',
      [`${MAKE}/helper.js`]: null,
    })
  ).data;
  assert.deepEqual(only.contracts["C.a.thing.make"].emits, []);
  assert.ok(!edgeIds(only).includes("writes:C.a.thing.make>S.a.thing"));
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
    [["", "tmp", "outside.js"].join("/"), "from outside its procedure"],
    // In a helper that main.js imports, which no other check reads.
    [`file://${["", "tmp", "outside.js"].join("/")}`, "from outside its procedure"],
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
  assert.deepEqual(data.contracts["C.a.thing.make"].undeclared, [{ action: "break", store: "a.thing" }]);
});

test("out of scope, a write its store does not declare does not fail the build and is still not drawn", () => {
  const COIN = "services/wallet/domains/coin";
  const { data, findings } = model(
    network({
      [`${COIN}/event_store/blossm.yaml`]: "procedure: event-store\ndomain: coin\nservice: wallet\nactions:\n  - mint\n",
      [`${COIN}/event_store/handlers.js`]: "export default {};\n",
      [`${COIN}/commands/mint/blossm.yaml`]: "procedure: command\nname: mint\ndomain: coin\nservice: wallet\n",
      [`${COIN}/commands/mint/main.js`]:
        'export default async () => ({\n  events: [{ action: "mint", root: "r" }, { action: "burn", root: "r" }],\n});\n',
    })
  );
  assert.deepEqual(findings, []);
  const k = data.contracts["C.wallet.coin.mint"];
  assert.deepEqual(k.emits, [{ action: "mint", store: "S.wallet.coin" }]);
  assert.deepEqual(k.undeclared, [{ action: "burn", store: "wallet.coin" }]);
  assert.deepEqual(data.edges.find((e) => e.id == "writes:C.wallet.coin.mint>S.wallet.coin").actions, ["mint"]);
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

test("a secret's name and a vendor's host are not refused, in source or outside it", () => {
  const helper =
    'export default (deps) => [deps.secret("payments-live-key"), "smtp.vendor.com"];\n';
  const { data, findings, denied } = model(network({ [`${MAKE}/helper.js`]: helper }));
  assert.deepEqual(findings, []);
  assert.equal(data.sources[`${MAKE}/helper.js`].raw, helper);
  data.contracts["C.a.thing.make"].behaviour.parts.Result = "read with payments-live-key, sent through smtp.vendor.com";
  assert.doesNotThrow(() => page(data, denied));
});

test("outside source, this deployment's names and credential material are refused, and the network's own domain is not", () => {
  const root = network();
  const withResult = (text) => {
    const { data, denied } = model(root);
    data.contracts["C.a.thing.make"].behaviour.parts.Result = text;
    return () => page(data, denied);
  };
  assert.doesNotThrow(withResult("mailed, as to someone at example.com"));
  assert.throws(withResult("in fixture-project-1234"), /holds a name of this deployment/);
  assert.throws(withResult(`kept at ${["", "Users", "someone", "x"].join("/")}`), /holds a path on someone's computer/);
  assert.throws(withResult("mailed to someone@example.com"), /holds an email/);
  // The network's own domain, as config.yaml names it, is a public name.
  const own = model(network({ "config.yaml": "network: thing.network\n" }));
  own.data.contracts["C.a.thing.make"].behaviour.parts.Result = "served at c.thing.a.thing.network";
  assert.doesNotThrow(() => page(own.data, own.denied));
});

test("the first page's words name every kind and domain in scope once, and nothing else", () => {
  const findings = (change) =>
    model(network(change === null ? { [GUIDE]: null } : { [GUIDE]: guide(change) })).findings;
  assert.deepEqual(findings(), []);
  assert.deepEqual(findings(null), [`${GUIDE}: is not there, so the first page has nothing to say`]);
  // Missing.
  assert.deepEqual(
    findings((g) => ({ ...g, request: g.request.slice(1) })),
    [`${GUIDE}: says nothing of the kind "command-gateway"`]
  );
  assert.deepEqual(
    findings((g) => ({ ...g, groups: [{ ...g.groups[0], domains: g.groups[0].domains.slice(1) }] })),
    [`${GUIDE}: says nothing of the domain "a/thing"`]
  );
  // Twice.
  assert.deepEqual(
    findings((g) => ({ ...g, request: [...g.request, g.request[1]] })),
    [`${GUIDE}: names the kind "command" more than once`]
  );
  assert.deepEqual(
    findings((g) => ({ ...g, groups: [...g.groups, { ...g.groups[0], domains: [g.groups[0].domains[0]] }] })),
    [`${GUIDE}: names the domain "a/thing" more than once`]
  );
  // Not there: a kind no procedure in scope has, and a domain that is not one.
  assert.deepEqual(
    findings((g) => ({ ...g, request: [...g.request, { kind: "job", text: "Runs." }, { kind: "widget", text: "No." }] })),
    [`${GUIDE}: names the kind "job", which is not there`, `${GUIDE}: names the kind "widget", which is not there`]
  );
  assert.deepEqual(
    findings((g) => ({ ...g, groups: [...g.groups, { title: "More", text: "Then.", domains: [{ id: "a/other", text: "No." }] }] })),
    [`${GUIDE}: names the domain "a/other", which is not there`]
  );
  // Words are needed, not only names.
  assert.deepEqual(
    findings((g) => ({ ...g, intro: " ", request: [{ kind: "command-gateway" }, ...g.request.slice(1)] })),
    [`${GUIDE}: intro has no text`, `${GUIDE}: the kind "command-gateway" has no text`]
  );
});

test("what breaks a rule of the first page has one line that says so, and nothing else has", () => {
  const findings = (change, files) =>
    model(network({ [GUIDE]: guide((g) => ({ ...g, exceptions: change(g.exceptions) })), ...files })).findings;
  const { data } = model(network());
  assert.deepEqual(data.guide.exceptions[0], { on: "views/thing", rule: "event-store", text: "Keeps no events." });
  // An exception that appears with no line, and a line whose exception went.
  assert.deepEqual(findings((all) => all.slice(1)), [
    `${GUIDE}: "views/thing" breaks the rule "event-store" and has no line in exceptions that says so`,
  ]);
  assert.deepEqual(findings((all) => [...all, all[0]]), [
    `${GUIDE}: "views/thing" breaks the rule "event-store" and has more than one line in exceptions that says so`,
  ]);
  assert.deepEqual(findings((all) => [...all, { on: "a/thing", rule: "event-store", text: "Keeps none." }]), [
    `${GUIDE}: the exception on "a/thing" is of the rule "event-store", which "a/thing" keeps`,
  ]);
  // A command whose code names no events writes none, and a fact that reads
  // no store reads no events.
  assert.deepEqual(
    findings((all) => all, { [`${MAKE}/main.js`]: "export default async () => ({ response: {} });\n", [`${MAKE}/helper.js`]: null })
      .filter((f) => f.startsWith(GUIDE)),
    [`${GUIDE}: "C.a.thing.make" breaks the rule "writes-events" and has no line in exceptions that says so`]
  );
  // So does one that only takes `events` apart and hands them to another
  // command. One that answers with them, or logs them, writes.
  const made = (body) => ({ [`${MAKE}/main.js`]: `export default async ({ options: { events } = {}, commandFn, logEventsFn }) => {\n${body}\n};\n`, [`${MAKE}/helper.js`]: null });
  const unlined = (files) => findings((all) => all, files).filter((f) => f.includes("writes-events")).length;
  assert.equal(unlined(made('  await commandFn({ name: "make", domain: "thing", options: { ...(events && { events }) } });\n  return { response: {} };')), 1);
  assert.equal(unlined(made("  return { events };")), 0);
  assert.equal(unlined(made("  await logEventsFn(events);\n  return { response: {} };")), 0);
  // A route that takes Basic credentials in place of a token, though strict.
  assert.deepEqual(
    findings((all) => all.slice(0, 1), { [`${THING}/command_gateway/blossm.yaml`]: "procedure: command-gateway\ndomain: thing\nservice: a\ncommands:\n  - name: make\n    basic: true\nruntimeServiceAccounts:\n  development: identity-1\n" }),
    [`${GUIDE}: "command-gateway.a.thing#make" breaks the rule "token" and has no line in exceptions that says so`]
  );
  // A line the model cannot check has no rule. It is still on a real thing,
  // with words, and nothing else.
  assert.deepEqual(findings((all) => [...all, { on: "C.a.thing.make", text: "Is slow." }]), []);
  assert.deepEqual(
    findings((all) => [
      ...all,
      { on: "C.a.thing.unmake", text: "No." },
      { on: "C.a.thing.make", rule: "tidy", text: "No." },
      { on: "C.a.thing.make", text: " ", because: "No." },
    ]),
    [
      `${GUIDE}: has an exception on "C.a.thing.unmake", which is not there`,
      `${GUIDE}: the exception on "C.a.thing.make" names the rule "tidy", which is not one of: event-store, token, writes-events, reads-events`,
      `${GUIDE}: the exception on "C.a.thing.make" has no text`,
      `${GUIDE}: the exception on "C.a.thing.make" has "because", which is not one of: on, rule, text`,
    ]
  );
});

test("the first page's words are held to the rule for everything outside source", () => {
  const { data, denied } = model(network({ [GUIDE]: guide((g) => ({ ...g, intro: "It is fixture-project-1234." })) }));
  assert.equal(data.guide.intro, "It is fixture-project-1234.");
  assert.throws(() => page(data, denied), /outside its source files the page line \d+ holds a name of this deployment/);
});

test("the kinds are in the order the first page gives, and a domain is laid out in those columns", () => {
  const { data } = model(network());
  assert.deepEqual(data.kinds.slice(0, 5), ["command-gateway", "command", "event-store", "projection", "view-store"]);
  assert.equal(data.kinds.length, 10);
  const layout = data.layouts["group:a/thing"];
  assert.deepEqual(layout.columns.map((c) => c.kind), ["command-gateway", "command", "event-store", "projection"]);
  const x = (id) => layout.nodes[id][0];
  assert.ok(x("command-gateway.a.thing") < x("C.a.thing.make"));
  assert.ok(x("C.a.thing.make") < x("S.a.thing"));
  assert.ok(x("S.a.thing") < x("P.thing.things"));
  // The projection is another domain's, so it is below the line.
  assert.ok(layout.nodes["P.thing.things"][1] > layout.others);
  assert.ok(layout.nodes["S.a.thing"][1] < layout.others);
  // A line starts on its box's edge and ends on the other's: boxes are 200 wide.
  const [first, , , last] = layout.edges["routes:command-gateway.a.thing>C.a.thing.make"];
  assert.deepEqual(first, [x("command-gateway.a.thing") + 100, layout.nodes["command-gateway.a.thing"][1]]);
  assert.deepEqual(last, [x("C.a.thing.make") - 100, layout.nodes["C.a.thing.make"][1]]);
  assert.ok(!data.layouts["group:views/thing"].columns.some((c) => c.kind == "command-gateway"));
});

test("a scenario gives its steps' words, in order, and nothing else", () => {
  const scenario = (n, body) => ({ [`tools/e2e/scenarios/${n}.mjs`]: `const secret = "not shown";\nexport default async ({ step }) => {\n${body}\n};\n` });
  const { data, findings } = model(
    network({
      ...scenario("10_last_one", '  await step("ends", async () => {});'),
      ...scenario("2_first", '  await step("starts a \\"thing\\"", async () => {});\n  await step(\n    "then makes one",\n    async () => {}\n  );'),
    })
  );
  assert.deepEqual(findings, []);
  assert.deepEqual(data.scenarios, [
    { file: "tools/e2e/scenarios/2_first.mjs", title: "first", steps: [{ label: 'starts a "thing"', line: 3 }, { label: "then makes one", line: 4 }] },
    { file: "tools/e2e/scenarios/10_last_one.mjs", title: "last one", steps: [{ label: "ends", line: 3 }] },
  ]);
  assert.ok(!JSON.stringify(data.scenarios).includes("not shown"));
  assert.deepEqual(
    model(network(scenario("1_made_up", "  await step(`a ${1}`, async () => {});"))).findings,
    ["tools/e2e/scenarios/1_made_up.mjs: a step is not named by a plain string in double quotes"]
  );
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
  assert.equal(JSON.parse(json).schemaVersion, 4);
});

test("a journey is its scenario's step and the model's edges, in the order written", () => {
  const { data, findings } = model(journeyed());
  assert.deepEqual(findings, []);
  const [journey] = data.journeys.list;
  assert.deepEqual(journey.steps[0].label, "makes one");
  assert.equal(journey.steps[0].line, 2);
  assert.deepEqual(
    journey.steps[0].hops.map((hop) => [hop.type, hop.from, hop.to, hop.mode, hop.waitsFor]),
    [
      ["external", "external:person", "command-gateway.a.thing", "external", "response"],
      ["routes", "command-gateway.a.thing", "C.a.thing.make", "sync", "response"],
      ["writes", "C.a.thing.make", "S.a.thing", "sync", "commit"],
      ["subscribes", "S.a.thing", "P.thing.things", "pubsub", "nothing"],
      ["external", "command-gateway.a.thing", "external:person", "external", undefined],
    ]
  );
  // The line to open is found by its words, in the code the hop leaves from.
  assert.deepEqual(journey.steps[0].hops[2].focus, { file: `${MAKE}/main.js`, lines: [3, 3] });
  assert.deepEqual(journey.steps[0].hops[2].actions, ["make"]);
  assert.doesNotThrow(() => page(data));
});

test("a journey's file has to be there, and a journey says what it is for", () => {
  assert.deepEqual(model(network({ [JOURNEYS]: null })).findings, [
    `${JOURNEYS}: is not there, so no journey can be shown`,
  ]);
  assert.deepEqual(model(journeyed((j) => ({ ...j, wants: " " }))).findings, [
    `${JOURNEYS}: journey "make-a-thing": wants has no text`,
  ]);
});

test("a journey step has to be exactly one step of its scenario", () => {
  const step = (label) => (j) => ({ ...j, steps: [{ ...j.steps[0], label }] });
  assert.deepEqual(model(journeyed(step("makes two"))).findings, [
    `${JOURNEYS}: journey "make-a-thing": "makes two" is not a step of ${SCENARIO}`,
  ]);
  assert.deepEqual(model(journeyed(step("twice"))).findings, [
    `${JOURNEYS}: journey "make-a-thing": the step "twice" names more than one step of ${SCENARIO}`,
  ]);
  assert.deepEqual(model(journeyed((j) => ({ ...j, scenario: "tools/e2e/scenarios/9_gone.mjs" }))).findings, [
    `${JOURNEYS}: journey "make-a-thing": its scenario tools/e2e/scenarios/9_gone.mjs is not there`,
  ]);
});

test("a hop has to be an edge of the model, and can say nothing the model says", () => {
  const at = (n, message) => [`${JOURNEYS}: journey "make-a-thing": step "makes one", hop ${n}: ${message}`];
  const with_ = (n, hop) => hops((all) => all.map((h, i) => (i == n - 1 ? hop(h) : h)));
  assert.deepEqual(
    model(journeyed(with_(2, (h) => ({ ...h, edge: "routes:command-gateway.a.thing>C.a.thing.break" })))).findings.slice(0, 1),
    at(2, "the model has no edge routes:command-gateway.a.thing>C.a.thing.break")
  );
  assert.deepEqual(
    model(journeyed(with_(3, (h) => ({ ...h, actions: ["mend"] })))).findings,
    at(3, 'writes:C.a.thing.make>S.a.thing has no event "mend"')
  );
  assert.deepEqual(
    model(journeyed(with_(2, (h) => ({ ...h, payload: { colour: "string" } })))).findings,
    at(2, 'a hop cannot say "payload"')
  );
  // An action worked out as the code runs can be named when it fits the
  // part of it that is written out and the store declares it, with a line to
  // show for it. Another action the store declares cannot.
  const store = (actions) =>
    `procedure: event-store\ndomain: thing\nservice: a\nactions:\n${actions.map((a) => `  - ${a}\n`).join("")}schema:\n  colour: String\n${"runtimeServiceAccounts"}:\n  development: identity-3\n`;
  const worked = {
    [`${MAKE}/main.js`]:
      'export default async ({ payload }) => ({\n  events: [\n    { action: "make", root: "r", payload: {} },\n    { action: `${payload.colour}-mend`, root: "r", payload: {} },\n  ],\n});\n',
    [`${MAKE}/helper.js`]: null,
    [`${THING}/event_store/blossm.yaml`]: store(["make", "re-mend", "melt"]),
    [`${THING}/event_store/handlers.js`]: 'export default { make: (state) => state, "re-mend": (state) => state, melt: (state) => state };\n',
  };
  const mended = model(journeyed(with_(3, (h) => ({ ...h, actions: ["re-mend"], focus: "-mend" })), worked));
  assert.deepEqual(mended.findings, []);
  assert.deepEqual(mended.data.contracts["C.a.thing.make"].unread, [{ pattern: ".+-mend", store: "S.a.thing" }]);
  assert.deepEqual(mended.data.journeys.list[0].steps[0].hops[2].unread, ["re-mend"]);
  assert.deepEqual(
    model(journeyed(with_(3, (h) => ({ ...h, actions: ["melt"], focus: "-mend" })), worked)).findings,
    at(3, 'writes:C.a.thing.make>S.a.thing has no event "melt"')
  );
  assert.deepEqual(
    model(journeyed(with_(3, (h) => ({ ...h, actions: ["re-mend"], focus: undefined })), worked)).findings.slice(0, 1),
    at(3, '"re-mend" is not read from the code, so the hop has no line to show for it')
  );
  // An authored write is to an event store, of events it declares, each named.
  const unwritten = {
    ...worked,
    [`${MAKE}/main.js`]:
      'export default async ({ payload }) => ({\n  events: [{ action: `${payload.colour}`, root: "r", payload: {} }],\n});\n',
  };
  const write = (more) => with_(3, () => ({ authored: "writes", from: "C.a.thing.make", to: "S.a.thing", focus: "payload.colour", ...more }));
  assert.deepEqual(model(journeyed(write({ actions: ["melt"] }), unwritten)).findings, []);
  assert.deepEqual(
    model(journeyed(write({ actions: ["mlet"] }), unwritten)).findings,
    at(3, 'S.a.thing declares no event "mlet"')
  );
  assert.deepEqual(
    model(journeyed(write({}), unwritten)).findings,
    at(3, "an authored write names the events it writes")
  );
  assert.deepEqual(
    model(journeyed(write({ to: "V.thing.things", actions: ["melt"] }), unwritten)).findings.slice(0, 1),
    at(3, "V.thing.things is not an event store, so nothing is written to it")
  );
  // A hop the model has an edge for is that edge, not an authored one.
  assert.deepEqual(
    model(journeyed(with_(3, () => ({ authored: "writes", from: "C.a.thing.make", to: "S.a.thing", actions: ["make"], focus: 'action: "make"' })))).findings,
    at(3, "the model has the edge writes:C.a.thing.make>S.a.thing, so the hop is that edge")
  );
  const authored = model(journeyed(with_(3, () => ({ authored: "reads", from: "C.a.thing.make", to: "S.a.thing", focus: 'action: "make"' }))));
  assert.deepEqual(authored.findings, []);
  assert.equal(authored.data.journeys.list[0].steps[0].hops[2].authored, true);
  // Its words have to be in the code once.
  assert.deepEqual(
    model(journeyed(with_(3, (h) => ({ ...h, focus: "colour" })))).findings,
    at(3, `"colour" is in ${MAKE}/main.js more than once`)
  );
  assert.deepEqual(
    model(journeyed(with_(3, (h) => ({ ...h, focus: "no such words" })))).findings,
    at(3, `"no such words" is not in ${MAKE}/main.js`)
  );
});

test("a step that is commented out is not a step of its scenario", () => {
  const commented = {
    [SCENARIO]:
      'export default async ({ step }) => {\n  // await step("makes one", async () => {});\n  /* await step("makes one", async () => {}); */\n  await step("twice", async () => {});\n};\n',
  };
  const { data, findings } = model(journeyed(undefined, commented));
  assert.deepEqual(findings, [`${JOURNEYS}: journey "make-a-thing": "makes one" is not a step of ${SCENARIO}`]);
  assert.deepEqual(data.scenarios[0].steps, [{ label: "twice", line: 4 }]);
});

test("a hop has to start where an earlier hop of its step arrived", () => {
  const at = (n, message) => [`${JOURNEYS}: journey "make-a-thing": step "makes one", hop ${n}: ${message}`];
  // Without the route, nothing reached the command that writes.
  assert.deepEqual(
    model(journeyed(hops((all) => all.filter((_, i) => i != 1)))).findings,
    at(2, "starts at C.a.thing.make, which no earlier hop of the step reached")
  );
  assert.deepEqual(
    model(journeyed(hops((all) => all.slice(1)))).findings.slice(0, 1),
    at(1, "a step starts with the person's request")
  );
});

test("what a hop waits for has to be what its edge is waited for as", () => {
  const at = (n, message) => [`${JOURNEYS}: journey "make-a-thing": step "makes one", hop ${n}: ${message}`];
  const waits = (n, waitsFor) => hops((all) => all.map((h, i) => (i == n - 1 ? { ...h, waitsFor } : h)));
  // A projection is reached only through Pub/Sub: no request runs its work.
  const delivered = 'subscribes:S.a.thing>P.thing.things is delivered through Pub/Sub and no request runs its work, so it waits for "nothing"';
  for (const wait of ["response", "completion", undefined])
    assert.deepEqual(model(journeyed(waits(4, wait))).findings, at(4, delivered));
  // A write is waited for as a write, and a route as an answer.
  for (const wait of ["nothing", "response", "completion"])
    assert.deepEqual(
      model(journeyed(waits(3, wait))).findings,
      at(3, `waits for "${wait}", and writes:C.a.thing.make>S.a.thing is a write, which is waited for as "commit"`)
    );
  assert.deepEqual(
    model(journeyed(waits(2, "commit"))).findings,
    at(2, 'waits for "commit", and routes:command-gateway.a.thing>C.a.thing.make is a call, which is waited for as "response"')
  );
  assert.deepEqual(model(journeyed(waits(3, undefined))).findings, []);
});

test("an event's work is waited for only where its command answers with afterCommit for it", () => {
  const at = (n, message) => [`${JOURNEYS}: journey "make-a-thing": step "makes one", hop ${n}: ${message}`];
  // The command runs on its own event, and has the request wait for that work.
  const inline = {
    [`${MAKE}/blossm.yaml`]: `procedure: command\nname: make\ndomain: thing\nservice: a\nevents:\n  - domain: thing\n    service: a\n    actions:\n      - make\n${"runtimeServiceAccounts"}:\n  development: identity-2\n`,
    [`${MAKE}/main.js`]:
      'const rule = "make.thing.a";\nexport default async ({ operation }) =>\n  operation\n    ? { events: [{ action: "mend", root: "r", payload: {} }] }\n    : { events: [{ action: "make", root: "r", payload: {} }], afterCommit: { rule } };\n',
    [`${MAKE}/helper.js`]: null,
    [`${THING}/event_store/blossm.yaml`]: `procedure: event-store\ndomain: thing\nservice: a\nactions:\n  - make\n  - mend\nschema:\n  colour: String\n${"runtimeServiceAccounts"}:\n  development: identity-3\n`,
    [`${THING}/event_store/handlers.js`]: "export default { make: (state) => state, mend: (state) => state };\n",
  };
  const run = (waitsFor) =>
    hops((all) => [...all.slice(0, 3), { edge: "subscribes:S.a.thing>C.a.thing.make", waitsFor }, all[4]]);
  const waited = model(journeyed(run("completion"), inline));
  assert.deepEqual(waited.findings, []);
  assert.deepEqual(waited.data.edges.find((e) => e.id == "subscribes:S.a.thing>C.a.thing.make").inline, ["make"]);
  assert.deepEqual(
    model(journeyed(run("nothing"), inline)).findings,
    at(4, 'subscribes:S.a.thing>C.a.thing.make is of work the request that saved the event runs too, so it waits for "completion"')
  );
  // Without afterCommit for the rule, the request does not run it.
  assert.deepEqual(
    model(journeyed(run("completion"), { ...inline, [`${MAKE}/main.js`]: inline[`${MAKE}/main.js`].replace(", afterCommit: { rule }", "") })).findings,
    at(4, 'subscribes:S.a.thing>C.a.thing.make is delivered through Pub/Sub and no request runs its work, so it waits for "nothing"')
  );
});

test("a branch has a step, and a step's branch is one the journey has", () => {
  const branched = (branches, branch) => (j) => ({ ...j, branches, steps: [{ ...j.steps[0], ...(branch && { branch }) }] });
  assert.deepEqual(model(journeyed(branched([{ id: "one", title: "One" }], "one"))).findings, []);
  assert.deepEqual(model(journeyed(branched([{ id: "one", title: "One" }]))).findings, [
    `${JOURNEYS}: journey "make-a-thing": the branch "one" has no step`,
  ]);
  assert.deepEqual(model(journeyed(branched([], "two"))).findings, [
    `${JOURNEYS}: journey "make-a-thing": the step "makes one" is of a branch "two" that is not there`,
  ]);
});

test("a journey's words are held to the rule for everything outside source", () => {
  const { data, denied } = model(journeyed((j) => ({ ...j, ends: "It is in fixture-project-1234." })));
  assert.throws(() => page(data, denied), /a name of this deployment/);
});
