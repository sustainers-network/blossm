// The owner's node tool of tools/register_node.mjs, with nothing real behind
// it: the network's gateways are answered here, from what their commands'
// own code answers. No test sends a request anywhere, and the only files
// written are under a temporary directory.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { EventEmitter } from "node:events";

import { CORE, Refusal, main, options, typed, work } from "../register_node.mjs";

const NODE_NETWORK = "development.example.network";
// Marked values that must never be shown.
const SECRET = "SECRETsecretSECRETsecretSECRETsecret1234";
const CODE = "918273";
const EMAIL = "owner-marked@example.com";
const SIGNED = "SIGNATUREMARK";
// A secret that is all letters, as some are.
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn";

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
    "c.node.system/verify": () => json(202, { network: NODE_NETWORK }),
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
const run = async (argv, { on, code = CODE, write } = {}) => {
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
      ...(write && { write }),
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
    LETTERS,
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
    // An answer's code, or a thrown error's name, that is not a known one is
    // not copied, though it is all letters, as a secret can be.
    [() => json(500, { code: LETTERS, message: LETTERS, name: LETTERS }), "status 500"],
    [() => { throw Object.assign(new Error(LETTERS), { name: LETTERS }); }, "no answer"],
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

  // A directory others, or the group, can write to.
  const shared = path.join(base, "shared");
  fs.mkdirSync(shared);
  fs.chmodSync(shared, 0o777);
  const grouped = path.join(base, "grouped");
  fs.mkdirSync(grouped);
  fs.chmodSync(grouped, 0o770);

  for (const [out, said] of [
    [taken, "already there"],
    [linked, "is a link"],
    [dangling, "is a link"],
    [path.join(repository, "key"), "inside a repository"],
    [path.join(repository, "deep", "inside", "key"), "inside a repository"],
    [path.join(door, "key"), "inside a repository"],
    [path.join(worktree, "key"), "inside a repository"],
    [path.join(base, "missing", "key"), "not there"],
    [path.join(shared, "key"), "not yours alone"],
    [path.join(grouped, "key"), "not yours alone"],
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
  assert.ok(r.text.includes("The file could not be made") && r.text.includes("No key was made"), r.text);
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
  assert.ok(down.text.includes("Starting a session failed: no answer."));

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

test("register-node: a scene of a verified node of another network is found out before a key is made", async () => {
  for (const answer of [
    () => json(200, { network: "another.example.network" }),
    () => json(202, { network: "another.example.network" }),
    () => json(200, { network: LETTERS }),
    // An answer that names no network is not taken for this one.
    () => json(200, {}),
    () => json(204, undefined),
  ]) {
    const out = path.join(dir(), "key");
    const r = await run(args(out, ["--scene", SCENE]), { on: { "c.node.system/verify": answer } });
    assert.equal(r.exit, undefined);
    assert.ok(!r.sent().includes("c.key.system/create"), "a key was made");
    assert.ok(!fs.existsSync(out));
  }
});

test("register-node: every byte of the secret is written however few are taken at a time, and a write that stops keeps what there is", async () => {
  // One byte at a time, then three, then the rest.
  const sizes = [1, 3];
  const short = (fd, bytes, at, length) => fs.writeSync(fd, bytes, at, Math.min(length, sizes.shift() ?? length));
  const out = path.join(dir(), "key");
  const whole = await run(args(out), { write: short });
  assert.equal(whole.exit, 0);
  assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET));

  // A write that fails, or takes nothing, after some bytes: the file is
  // kept with what was written, is not proven, and the key is named.
  for (const then of [
    () => { throw new Error(`disk ${SECRET}`); },
    () => 0,
  ]) {
    let calls = 0;
    const out = path.join(dir(), "key");
    const r = await run(args(out), {
      write: (fd, bytes, at) => (calls++ ? then() : fs.writeSync(fd, bytes, at, 7)),
    });
    assert.equal(r.exit, undefined);
    assert.deepEqual(fs.readFileSync(out), Buffer.from(SECRET.slice(0, 7)));
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    assert.ok(r.text.includes(`The secret of the key ${KEY} could not be written whole.`), r.text);
    assert.ok(r.text.includes(out) && r.text.includes("not the whole secret"));
    assert.ok(!r.sent().includes("c.connection.system/open"));
    assert.equal(r.calls.filter(({ route }) => route == "c.key.system/create").length, 1);
  }

  // A write that fails before any byte: the empty file is removed.
  const none = path.join(dir(), "key");
  const r = await run(args(none), { write: () => { throw new Error("disk"); } });
  assert.equal(r.exit, undefined);
  assert.ok(r.text.includes("Nothing of it was written.") && r.text.includes(KEY));
  assert.ok(!fs.existsSync(none));
});

test("register-node: a directory or a file put in the reserved place is found out, and nothing of anyone's is written to or removed", async () => {
  // The directory is replaced while the DNS record is waited for, by one
  // inside a repository: no file is made in it and no key is asked for.
  {
    const base = dir();
    const home = path.join(base, "home");
    fs.mkdirSync(home);
    const out = path.join(home, "key");
    const r = await run(args(out), {
      on: {
        "c.node.system/verify": (call, nth, answer) => {
          fs.renameSync(home, path.join(base, "moved"));
          fs.mkdirSync(path.join(home, ".git"), { recursive: true });
          return answer(call);
        },
      },
    });
    assert.equal(r.exit, undefined);
    assert.ok(r.text.includes("No key was made"), r.text);
    assert.ok(!r.sent().includes("c.key.system/create"));
    assert.deepEqual(fs.readdirSync(home), [".git"]);
    assert.deepEqual(fs.readdirSync(path.join(base, "moved")), []);
  }

  // The directory is replaced by a link to a repository while it waits.
  {
    const base = dir();
    const home = path.join(base, "home");
    fs.mkdirSync(home);
    const repository = path.join(base, "repository");
    fs.mkdirSync(path.join(repository, ".git"), { recursive: true });
    const r = await run(args(path.join(home, "key")), {
      on: {
        "c.node.system/verify": (call, nth, answer) => {
          fs.renameSync(home, path.join(base, "moved"));
          fs.symlinkSync(repository, home);
          return answer(call);
        },
      },
    });
    assert.ok(r.text.includes("No key was made"), r.text);
    assert.ok(!r.sent().includes("c.key.system/create"));
    assert.deepEqual(fs.readdirSync(repository), [".git"]);
  }

  // The directory is replaced after the file was reserved, while the key is
  // made. The secret is written nowhere, and the file now at the path, which
  // is someone else's, is neither written to nor removed.
  for (const answer of [undefined, () => json(500, { code: "InternalServer" })]) {
    const base = dir();
    const home = path.join(base, "home");
    fs.mkdirSync(home);
    const out = path.join(home, "key");
    const r = await run(args(out), {
      on: {
        "c.key.system/create": (call, nth, made) => {
          fs.renameSync(home, path.join(base, "moved"));
          fs.mkdirSync(home);
          fs.writeFileSync(out, "");
          return (answer ?? made)(call);
        },
      },
    });
    assert.equal(r.exit, undefined);
    assert.equal(fs.readFileSync(out, "utf8"), "", "the file put there was written to");
    assert.equal(fs.readFileSync(path.join(base, "moved", "key"), "utf8"), "", "the secret went to a file that moved");
    assert.ok(!r.sent().includes("c.connection.system/open"));
    assert.ok(
      r.text.includes(answer ? "The file was not removed" : `while the key ${KEY} was made, so its secret was not written anywhere`),
      r.text
    );
  }

  // The file itself is replaced after it was reserved: by another file, by
  // a link, or given a second name. The same holds.
  for (const swap of [
    (out) => {
      fs.unlinkSync(out);
      fs.writeFileSync(out, "someone's");
    },
    (out, base) => {
      fs.unlinkSync(out);
      fs.writeFileSync(path.join(base, "target"), "someone's");
      fs.symlinkSync(path.join(base, "target"), out);
    },
    (out, base) => fs.linkSync(out, path.join(base, "second-name")),
  ])
    for (const answer of [undefined, () => { throw new Error("lost"); }]) {
      const base = dir();
      const home = path.join(base, "home");
      fs.mkdirSync(home);
      const out = path.join(home, "key");
      const r = await run(args(out), {
        on: {
          "c.key.system/create": (call, nth, made) => {
            swap(out, base);
            return (answer ?? made)(call);
          },
        },
      });
      assert.equal(r.exit, undefined);
      // What is at the path is as the swap left it: not written to, not removed.
      assert.ok(fs.lstatSync(out, { throwIfNoEntry: false }), "what was put there was removed");
      assert.ok(["", "someone's"].includes(fs.readFileSync(out, "utf8")));
      for (const name of fs.readdirSync(base).filter((name) => name != "home"))
        assert.ok(["", "someone's"].includes(fs.readFileSync(path.join(base, name), "utf8")));
      assert.ok(!r.sent().includes("c.connection.system/open"));
    }
});

test("register-node: the proof reads only a plain file of the owner's, for the owner alone, opened once and never through a link", async () => {
  const base = dir();
  const proving = (out) => ["--core-network", CORE, "--node-network", NODE_NETWORK, "--out", out, "--prove", KEY];
  const good = path.join(base, "good");
  fs.writeFileSync(good, SECRET, { mode: 0o600 });
  assert.equal((await run(proving(good))).exit, 0);

  const linked = path.join(base, "linked");
  fs.symlinkSync(good, linked);
  const wide = path.join(base, "wide");
  fs.writeFileSync(wide, SECRET, { mode: 0o600 });
  fs.chmodSync(wide, 0o644);
  const named = path.join(base, "named");
  fs.writeFileSync(named, SECRET, { mode: 0o600 });
  fs.linkSync(named, path.join(base, "named-again"));
  const empty = path.join(base, "empty");
  fs.writeFileSync(empty, "", { mode: 0o600 });
  const large = path.join(base, "large");
  fs.writeFileSync(large, "x".repeat(5000), { mode: 0o600 });
  const folder = path.join(base, "folder");
  fs.mkdirSync(folder, { mode: 0o700 });

  for (const out of [linked, wide, named, empty, large, folder, path.join(base, "missing"), "relative"]) {
    const r = await run(proving(out));
    assert.equal(r.error?.code, 2, out);
    // Nothing of the file was sent anywhere.
    assert.deepEqual(r.calls, [], out);
  }
});

// The command line itself: its prompt, and what reaches its two streams.
const terminal = ({ isTTY = true, fails } = {}) => {
  const input = new EventEmitter();
  const raw = [];
  Object.assign(input, {
    isTTY,
    setRawMode: (on) => {
      raw.push(on);
      if (fails && on) throw new Error("no raw mode");
    },
    resume: () => {},
    pause: () => {},
  });
  const written = [];
  const stream = () => ({ write: (text) => (written.push(text), true) });
  return { input, raw, written, output: stream(), errors: stream(), text: () => written.join("") };
};
// Types once the prompt is listening.
const type = (t, text) => setImmediate(() => t.input.emit("data", Buffer.from(text)));

test("register-node: what is typed at the prompt is never written back, and raw mode is ended however it ends", async () => {
  // Enter, with a correction on the way.
  let t = terminal();
  type(t, `9x\u007f${CODE.slice(1)}\r`);
  assert.equal(await typed("The code:", t), CODE);
  assert.deepEqual(t.raw, [true, false]);
  assert.equal(t.text(), "The code: \n");
  assert.equal(t.input.listenerCount("data"), 0);

  // Typed a byte at a time.
  t = terminal();
  setImmediate(() => [...`${CODE}\n`].forEach((char) => t.input.emit("data", Buffer.from(char))));
  assert.equal(await typed("The code:", t), CODE);
  assert.equal(t.text(), "The code: \n");

  // Ctrl-C and Ctrl-D stop it.
  for (const stop of ["\u0003", "\u0004"]) {
    t = terminal();
    type(t, `${CODE}${stop}`);
    await assert.rejects(typed("The code:", t), Refusal);
    assert.deepEqual(t.raw, [true, false]);
    assert.ok(!t.text().includes(CODE));
  }

  // The input closing or failing.
  for (const event of ["end", "error"]) {
    t = terminal();
    setImmediate(() => {
      t.input.emit("data", Buffer.from(CODE));
      t.input.emit(event, new Error(CODE));
    });
    await assert.rejects(typed("The code:", t), Refusal);
    assert.deepEqual(t.raw, [true, false]);
    assert.ok(!t.text().includes(CODE));
  }

  // A terminal that cannot be put in raw mode, and no terminal at all.
  t = terminal({ fails: true });
  await assert.rejects(typed("The code:", t), Refusal);
  assert.deepEqual(t.raw, [true, false]);
  t = terminal({ isTTY: false });
  await assert.rejects(typed("The code:", t), Refusal);
  assert.deepEqual(t.raw, []);
});

test("register-node: nothing from an answer or a thrown error reaches the command line's streams, a stack included", async () => {
  // The whole journey through the command line, the code typed at its prompt.
  const journey = async (on, write) => {
    const net = network(on);
    const t = terminal();
    const out = path.join(dir(), "key");
    const typing = setInterval(() => t.input.listenerCount("data") && t.input.emit("data", Buffer.from(`${CODE}\r`)), 1);
    let code;
    try {
      code = await main({ argv: args(out), fetchFn: net.fetchFn, sleep: async () => {}, ...t, ...(write && { write }) });
    } finally {
      clearInterval(typing);
    }
    const text = t.text();
    for (const hidden of [SECRET, LETTERS, CODE, EMAIL, SIGNED, "    at ", "Error", "file://"])
      assert.ok(!text.includes(hidden), `${hidden.slice(0, 8)}: ${text}`);
    assert.equal(t.raw.filter(Boolean).length, t.raw.length / 2);
    return { code, text, out, net };
  };

  const done = await journey();
  assert.equal(done.code, 0);
  assert.ok(done.text.includes("Done."));

  // Answers that carry an all-letter secret wherever an error's name goes.
  for (const route of ["c.session.core/start", "c.node.system/register", "c.node.system/verify", "c.key.system/create", "c.connection.system/open"])
    for (const answer of [
      () => json(500, { code: LETTERS, message: LETTERS, info: { record: LETTERS, reason: LETTERS } }),
      () => json(400, { code: LETTERS, info: { record: LETTERS, type: "TXT", value: LETTERS } }),
      () => { throw Object.assign(new Error(LETTERS), { name: LETTERS }); },
      () => { throw LETTERS; },
    ]) {
      const failed = await journey({ [route]: answer });
      assert.equal(failed.code, 1, route);
    }

  // An error that is not the tool's own is one fixed line.
  const t = terminal();
  const code = await main({ argv: null, ...t });
  assert.equal(code, 1);
  assert.equal(t.text(), "The node could not be registered.\n");
});

test("options accepts -e/--env and resolves core network from config.yaml", () => {
  const staging = options([
    "-e", "staging",
    "--core-network", "staging.blossm.network",
    "--node-network", NODE_NETWORK,
    "--email", EMAIL,
    "--out", "/tmp/key.secret",
    "--key-name", "staging-key",
  ]);
  assert.equal(staging.env, "staging");
  assert.equal(staging.coreNetwork, "staging.blossm.network");

  assert.throws(
    () =>
      options([
        "-e", "unknown",
        "--core-network", "unknown.blossm.network",
        "--node-network", NODE_NETWORK,
        "--email", EMAIL,
        "--out", "/tmp/key.secret",
        "--key-name", "k",
      ]),
    /No core network is configured/,
  );
});
