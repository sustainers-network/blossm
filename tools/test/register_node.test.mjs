// The owner's node tool of tools/register_node.mjs, with nothing real behind
// it: the network's gateways are answered here, from what their commands'
// own code answers. No test sends a request anywhere, and the only files
// written are under a temporary directory.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CORE, Refusal, work } from "../register_node.mjs";

const NODE_NETWORK = "development.example.network";
// Marked values that must never be shown.
const SECRET = "SECRETsecretSECRETsecretSECRETsecret1234";
const CODE = "918273";
const EMAIL = "owner-marked@example.com";
const SIGNED = "SIGNATUREMARK";

const NODE = "11111111-1111-4111-8111-111111111111";
const SCENE = "22222222-2222-4222-8222-222222222222";
const KEY = "33333333-3333-4333-8333-333333333333";

const token = (context) =>
  `${Buffer.from("{}").toString("base64url")}.${Buffer.from(JSON.stringify({ context })).toString("base64url")}.${SIGNED}`;
const json = (status, body, cookie) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...(cookie && { "set-cookie": `access=${cookie}; Path=/; HttpOnly` }) },
  });

// The gateways. `on` replaces what a route answers: a function of the call
// and of how many times the route has been called, returning a Response or
// throwing. Everything sent is kept in `calls`.
const network = (on = {}) => {
  const calls = [];
  let context = {};
  const routes = {
    "c.session.core/start": () => json(202, {}, token((context = { session: { root: "some-session" } }))),
    "c.session.core/save": () => json(202, {}),
    "c.challenge.core/answer": ({ body }) =>
      body.payload.code == CODE
        ? json(202, {}, token((context = { ...context, principal: { root: "some-principal" } })))
        : json(400, { code: "BadRequest", message: `wrong ${body.payload.code}` }),
    "c.node.system/register": () =>
      json(202, { receipt: { node: { root: NODE }, scene: { root: SCENE }, group: { root: "some-group" } } }),
    "c.session.core/change-scene": ({ body }) =>
      json(202, {}, token((context = { ...context, scene: { root: body.payload.scene }, node: { root: NODE }, domain: "node" }))),
    "c.node.system/verify": () => json(202, {}),
    "c.key.system/create": () => json(202, { root: KEY, secret: SECRET, receipt: { key: { root: KEY } } }),
    "c.connection.system/open": () =>
      json(200, { token: { network: CORE, key: "access", value: token({ network: NODE_NETWORK, key: { root: KEY } }) } }),
  };
  // A request this network has no answer for. The tool takes a thrown error
  // for a request that got no answer, so these are kept and checked apart.
  const strays = [];
  const fetchFn = async (url, init) => {
    const { protocol, host, pathname, search } = new URL(url);
    const route = `${host.slice(0, -CORE.length - 1)}${pathname}`;
    const call = { route, init, body: init.body && JSON.parse(init.body), headers: init.headers };
    calls.push(call);
    if (protocol != "https:" || !host.endsWith(`.${CORE}`) || search || !routes[route]) {
      strays.push(url);
      throw new Error("no such route");
    }
    const nth = calls.filter((c) => c.route == route).length;
    return (on[route] ?? routes[route])(call, nth, routes[route]);
  };
  return { fetchFn, calls, strays, sent: () => calls.map(({ route }) => route) };
};

const dir = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "register-node-"));
const args = (out, more = []) => [
  "--core-network", CORE,
  "--node-network", NODE_NETWORK,
  "--email", EMAIL,
  "--out", out,
  "--key-name", "some label",
  ...more,
];

// A run, with everything it showed the owner: what it printed, what it
// asked and what it stopped with.
const run = async (argv, { on, code = CODE } = {}) => {
  const net = network(on);
  const shown = [];
  let exit, error;
  try {
    exit = await work({
      argv,
      fetchFn: net.fetchFn,
      ask: async (question) => (shown.push(question), code),
      pause: async (question) => void shown.push(question),
      print: (line) => shown.push(line),
      sleep: async () => {},
    });
  } catch (thrown) {
    error = thrown;
    assert.ok(thrown instanceof Refusal, String(thrown));
    shown.push(thrown.message);
  }
  assert.deepEqual(net.strays, []);
  const text = shown.join("\n");
  // Nothing secret is shown, whatever happened: the secret, the Basic value,
  // a token or cookie, the code, the address or the idempotency value.
  const idempotency = net.calls.map(({ body }) => body?.headers?.idempotency).filter(Boolean);
  for (const hidden of [
    SECRET,
    Buffer.from(`${KEY}:${SECRET}`).toString("base64"),
    SIGNED,
    CODE,
    EMAIL,
    ...idempotency,
  ])
    assert.ok(!text.includes(hidden), `shown: ${hidden.slice(0, 6)}...`);
  return { ...net, exit, error, text };
};

const JOURNEY = [
  "c.session.core/start",
  "c.session.core/save",
  "c.challenge.core/answer",
  "c.node.system/register",
  "c.session.core/change-scene",
  "c.node.system/verify",
  "c.key.system/create",
  "c.connection.system/open",
];

test("register-node: signs in, registers, verifies, keeps the key's secret and proves it", async () => {
  for (const umask of [0o000, 0o077, 0o022]) {
    const out = path.join(dir(), "core-network-key");
    const before = process.umask(umask);
    let r;
    try {
      r = await run(args(out));
    } finally {
      process.umask(before);
    }
    assert.equal(r.exit, 0);
    assert.deepEqual(r.sent(), JOURNEY);

    // The exact bytes of the secret, with no newline, for the owner alone.
    assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET));
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);

    // Every request refuses a redirect and is a POST over HTTPS.
    for (const { init } of r.calls) {
      assert.equal(init.redirect, "error");
      assert.equal(init.method, "POST");
      assert.ok(init.signal);
    }
    const by = Object.fromEntries(r.calls.map((call) => [call.route, call]));
    assert.deepEqual(by["c.session.core/save"].body.payload, { email: EMAIL });
    assert.deepEqual(by["c.challenge.core/answer"].body.payload, { code: CODE });
    assert.deepEqual(by["c.node.system/register"].body.payload, { network: NODE_NETWORK });
    assert.match(by["c.node.system/register"].body.headers.idempotency, /^[0-9a-f-]{36}$/);
    assert.deepEqual(by["c.session.core/change-scene"].body.payload, { scene: SCENE });
    assert.deepEqual(by["c.key.system/create"].body.payload, { name: "some label", roles: ["NodeNetwork"] });
    // The key opens the connection with its root and secret and no cookie.
    assert.equal(
      by["c.connection.system/open"].headers.authorization,
      `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString("base64")}`
    );
    assert.equal(by["c.connection.system/open"].headers.cookie, undefined);
    // The session's cookie is sent on from one request to the next.
    assert.match(by["c.key.system/create"].headers.cookie, /^access=/);

    // What the owner is told: the roots, the path and how far it got.
    for (const told of [NODE, SCENE, KEY, out, `--scene ${SCENE}`, "Done."]) assert.ok(r.text.includes(told), told);
  }
});

test("register-node: a registration that gets no answer is sent again with the same idempotency value, and the key is asked for once", async () => {
  const out = path.join(dir(), "key");
  const r = await run(args(out), {
    on: {
      "c.node.system/register": (call, nth, answer) => {
        if (nth == 1) return json(503, { code: "ServiceUnavailable" });
        if (nth == 2) throw new Error(`lost ${SECRET}`);
        return answer(call);
      },
    },
  });
  assert.equal(r.exit, 0);
  const registrations = r.calls.filter(({ route }) => route == "c.node.system/register");
  assert.equal(registrations.length, 3);
  assert.equal(new Set(registrations.map(({ body }) => body.headers.idempotency)).size, 1);
  assert.equal(r.calls.filter(({ route }) => route == "c.key.system/create").length, 1);

  // It gives up after three, having made no file and asked for no key.
  const never = await run(args(path.join(dir(), "key")), {
    on: { "c.node.system/register": () => json(500, { code: "InternalServer", message: SECRET }) },
  });
  assert.equal(never.exit, undefined);
  assert.equal(never.calls.filter(({ route }) => route == "c.node.system/register").length, 3);
  assert.ok(!never.sent().includes("c.key.system/create"));
  assert.match(never.text, /Registering the node failed: status 500 InternalServer\./);
});

test("register-node: a key that is not answered with a secret is never asked for again, and the empty file is removed", async () => {
  for (const [answer, said] of [
    [() => { throw Object.assign(new Error(`timed out ${SECRET}`), { name: "TimeoutError" }); }, "no answer (TimeoutError)"],
    [() => json(500, { code: "InternalServer", secret: SECRET }), "status 500 InternalServer"],
    [() => json(502, undefined), "status 502"],
    [() => json(403, { code: "Forbidden" }), "status 403 Forbidden"],
    [() => json(202, { root: KEY }), "status 202 with no root and secret"],
    [() => json(202, { root: "not-a-root", secret: SECRET }), "status 202 with no root and secret"],
    [() => json(200, { root: KEY, secret: SECRET }), "status 200"],
  ]) {
    const out = path.join(dir(), "key");
    let reserved;
    const r = await run(args(out), {
      on: {
        "c.key.system/create": () => {
          // The file is there, empty and the owner's alone, before the key is asked for.
          reserved = fs.statSync(out);
          return answer();
        },
      },
    });
    assert.equal(reserved.size, 0);
    assert.equal(reserved.mode & 0o777, 0o600);
    assert.equal(r.exit, undefined);
    assert.equal(r.error.code, 1);
    assert.equal(r.calls.filter(({ route }) => route == "c.key.system/create").length, 1);
    assert.ok(!r.sent().includes("c.connection.system/open"));
    assert.ok(!fs.existsSync(out), "the reservation was left");
    assert.ok(r.text.includes(`Making the key failed: ${said}.`), r.text);
    assert.ok(r.text.includes(`--scene ${SCENE}`));
  }
});

test("register-node: once the secret is written the file is kept when the proof fails, and the proof can be run again alone", async () => {
  for (const [answer, said] of [
    [() => json(401, { code: "InvalidCredentials", message: SECRET }), "status 401 InvalidCredentials"],
    [() => json(202, { token: { value: token({ network: NODE_NETWORK }) } }), "status 202"],
    [() => json(200, { receipt: {} }), "status 200 with no token"],
    [() => json(200, { token: { value: `not-a-token.${SIGNED}` } }), "status 200 with a token that cannot be read"],
    [() => json(200, { token: { value: token({ network: "another.example.network" }) } }), "status 200 with a token for another network"],
    [() => { throw new TypeError(`fetch failed ${SECRET}`); }, "no answer (TypeError)"],
  ]) {
    const out = path.join(dir(), "key");
    const r = await run(args(out), { on: { "c.connection.system/open": answer } });
    assert.equal(r.exit, undefined);
    assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET));
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    // The proof is asked for once here, and the key never again.
    assert.equal(r.calls.filter(({ route }) => route == "c.connection.system/open").length, 1);
    assert.equal(r.calls.filter(({ route }) => route == "c.key.system/create").length, 1);
    assert.ok(r.text.includes(`The key ${KEY} did not open a connection: ${said}.`), r.text);
    assert.ok(r.text.includes(out) && r.text.includes(`--prove ${KEY}`));

    // The same run again is refused: nothing is written over.
    const again = await run(args(out));
    assert.equal(again.error.code, 2);
    assert.deepEqual(again.calls, []);

    // The proof alone, from the kept file: one request, and no sign-in.
    const proving = ["--core-network", CORE, "--node-network", NODE_NETWORK, "--out", out, "--prove", KEY];
    const proved = await run(proving);
    assert.equal(proved.exit, 0);
    assert.deepEqual(proved.sent(), ["c.connection.system/open"]);
    assert.equal(
      proved.calls[0].headers.authorization,
      `Basic ${Buffer.from(`${KEY}:${SECRET}`).toString("base64")}`
    );
    const unproved = await run(proving, { on: { "c.connection.system/open": answer } });
    assert.equal(unproved.exit, undefined);
    assert.ok(unproved.text.includes(said));
    assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET));
  }
});

test("register-node: a path that is taken, a link, in a repository or not absolute is refused before anything is sent", async () => {
  const base = dir();
  const taken = path.join(base, "taken");
  fs.writeFileSync(taken, "something of the owner's");
  const linked = path.join(base, "linked");
  fs.symlinkSync(taken, linked);
  const dangling = path.join(base, "dangling");
  fs.symlinkSync(path.join(base, "nowhere"), dangling);
  const repository = path.join(base, "repository");
  fs.mkdirSync(path.join(repository, ".git"), { recursive: true });
  fs.mkdirSync(path.join(repository, "deep", "inside"), { recursive: true });
  // A directory reached through a link into a repository is in it too.
  const door = path.join(base, "door");
  fs.symlinkSync(path.join(repository, "deep"), door);
  // A worktree's `.git` is a file.
  const worktree = path.join(base, "worktree");
  fs.mkdirSync(worktree);
  fs.writeFileSync(path.join(worktree, ".git"), "gitdir: elsewhere");

  for (const [out, said] of [
    [taken, "already there"],
    [linked, "is a link"],
    [dangling, "is a link"],
    [path.join(repository, "key"), "inside a repository"],
    [path.join(repository, "deep", "inside", "key"), "inside a repository"],
    [path.join(door, "key"), "inside a repository"],
    [path.join(worktree, "key"), "inside a repository"],
    [path.join(base, "missing", "key"), "not there"],
    [path.join(taken, "key"), "not a directory"],
    ["relative/key", "absolute path"],
  ]) {
    const r = await run(args(out));
    assert.equal(r.error?.code, 2, out);
    assert.ok(r.text.includes(said), r.text);
    assert.deepEqual(r.calls, []);
  }
  assert.equal(fs.readFileSync(taken, "utf8"), "something of the owner's");
  assert.deepEqual(fs.readdirSync(repository).sort(), [".git", "deep"]);
  assert.ok(!fs.existsSync(path.join(base, "nowhere")));

  // A file that turns up after the checks is not written over either.
  const late = path.join(base, "late");
  const r = await run(args(late), {
    on: {
      "c.node.system/verify": (call, nth, answer) => {
        fs.symlinkSync(taken, late);
        return answer(call);
      },
    },
  });
  assert.equal(r.exit, undefined);
  assert.ok(r.text.includes("The file could not be made") && r.text.includes("No key was made"));
  assert.ok(!r.sent().includes("c.key.system/create"));
  assert.equal(fs.readFileSync(taken, "utf8"), "something of the owner's");
});

test("register-node: the DNS record is printed and checked again when the owner says, or the run stops to be carried on", async () => {
  const unproven = () =>
    json(400, {
      code: "BadRequest",
      info: { record: `_blossm.${NODE_NETWORK}`, type: "TXT", value: `blossm-node=${NODE}` },
    });
  const record = `_blossm.${NODE_NETWORK}  TXT  "blossm-node=${NODE}"`;

  // Checked again each time the owner presses Enter, until it is there.
  const out = path.join(dir(), "key");
  const waited = await run(args(out), {
    on: { "c.node.system/verify": (call, nth, answer) => (nth < 3 ? unproven() : answer(call)) },
  });
  assert.equal(waited.exit, 0);
  assert.equal(waited.calls.filter(({ route }) => route == "c.node.system/verify").length, 3);
  assert.equal(waited.text.split(record).length - 1, 2);
  assert.equal(waited.text.split("Press Enter").length - 1, 2);
  assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET));

  // With --no-wait it stops, with no key and no file, and says how to go on.
  const later = path.join(dir(), "key");
  const stopped = await run(args(later, ["--no-wait"]), { on: { "c.node.system/verify": unproven } });
  assert.equal(stopped.exit, 3);
  assert.ok(stopped.text.includes(record) && stopped.text.includes(`--scene ${SCENE}`));
  assert.ok(!stopped.sent().includes("c.key.system/create"));
  assert.ok(!fs.existsSync(later));

  // Carried on: the same node by its scene, not registered again.
  const resumed = await run(args(later, ["--scene", SCENE]));
  assert.equal(resumed.exit, 0);
  assert.deepEqual(resumed.sent(), JOURNEY.filter((route) => route != "c.node.system/register"));
  assert.deepEqual(fs.readFileSync(later), Buffer.from(SECRET));

  // A node that is still being registered is asked again by itself.
  const early = await run(args(path.join(dir(), "key")), {
    on: {
      "c.node.system/verify": (call, nth, answer) =>
        nth < 3 ? json(409, { code: "Conflict", info: { reason: "registering" } }) : answer(call),
    },
  });
  assert.equal(early.exit, 0);

  // A scene of a node registered for another network, or a record that is
  // not this node's, makes no key.
  for (const info of [
    { record: "_blossm.another.example.network", type: "TXT", value: `blossm-node=${NODE}` },
    { record: `_blossm.${NODE_NETWORK}`, type: "TXT", value: `blossm-node=${SECRET}` },
  ]) {
    const other = await run(args(path.join(dir(), "key"), ["--scene", SCENE]), {
      on: { "c.node.system/verify": () => json(400, { code: "BadRequest", info }) },
    });
    assert.equal(other.exit, undefined);
    assert.ok(other.text.includes("was not registered for"));
    assert.ok(!other.sent().includes("c.key.system/create"));
  }

  // Any other refusal stops the run with its status and name.
  const refused = await run(args(path.join(dir(), "key")), {
    on: { "c.node.system/verify": () => json(403, { code: "Forbidden", message: SECRET }) },
  });
  assert.ok(refused.text.includes("Verifying the node failed: status 403 Forbidden."));
});

test("register-node: a sign-in that fails, or a scene that is not a node's, stops before anything is made", async () => {
  const wrong = await run(args(path.join(dir(), "key")), { code: "000000" });
  assert.deepEqual(wrong.sent(), JOURNEY.slice(0, 3));
  assert.ok(wrong.text.includes("Signing in with the code failed: status 400 BadRequest."));
  assert.ok(!wrong.text.includes("000000"));

  const none = await run(args(path.join(dir(), "key")), { code: "  " });
  assert.deepEqual(none.sent(), JOURNEY.slice(0, 2));

  const down = await run(args(path.join(dir(), "key")), {
    on: { "c.session.core/start": () => { throw new Error(`refused ${EMAIL}`); } },
  });
  assert.deepEqual(down.sent(), JOURNEY.slice(0, 1));
  assert.ok(down.text.includes("Starting a session failed: no answer (Error)."));

  // A scene the session enters that names no node.
  const out = path.join(dir(), "key");
  const elsewhere = await run(args(out, ["--scene", SCENE]), {
    on: {
      "c.session.core/change-scene": () =>
        json(202, {}, token({ session: {}, scene: { root: SCENE }, domain: "team" })),
    },
  });
  assert.ok(elsewhere.text.includes("not a node's"));
  assert.ok(!elsewhere.sent().includes("c.node.system/verify"));
  assert.ok(!fs.existsSync(out));
});

test("register-node: only the pinned network, known flags and well-formed values are taken", async () => {
  const out = path.join(dir(), "key");
  const base = args(out);
  const without = (flag) => base.filter((_, i) => base[i] != flag && base[i - 1] != flag);
  const having = (flag, value) => base.map((given, i) => (base[i - 1] == flag ? value : given));
  for (const argv of [
    [],
    without("--email"),
    without("--out"),
    without("--key-name"),
    without("--node-network"),
    without("--core-network"),
    // The code is typed, never passed.
    [...base, "--code", CODE],
    [...base, "--email", EMAIL],
    [...base, "--scene"],
    [...base, "--scene", "not-a-root"],
    [...base, "--prove", KEY],
    having("--core-network", "blossm.network"),
    having("--core-network", "development.blossm.network.example.com"),
    having("--node-network", CORE),
    having("--node-network", `node.${CORE}`),
    having("--node-network", "Development.Example.Network"),
    having("--node-network", "example.network/path"),
    having("--node-network", "localhost"),
    having("--email", "no-address"),
    having("--key-name", " "),
  ]) {
    const r = await run(argv);
    assert.equal(r.error?.code, 2, argv.join(" "));
    assert.deepEqual(r.calls, []);
  }
  assert.ok(!fs.existsSync(out));
});
