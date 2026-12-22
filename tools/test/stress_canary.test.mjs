// The canary runner of tools/stress/canary.mjs, run whole against a network
// that is made up here: a small model of the routes the canary uses, which
// answers as docs/CORE_AUTH_BEHAVIOUR.md says the deployed ones do, and a
// clock the test moves. Each test bends one answer and reads the report.
//
// The journeys, the actor and its cookies, and the runner are the real ones.
// The network is not: nothing here says a deployed service answers so. The
// model is written from the same reading of the services as the runner, so
// where the runner depends on how a real request behaves, the tests at the
// end use the real thing instead: `fetch` against a server on this machine
// for headers that come before a body, and the command itself for which
// network it will go to.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ALLOWED,
  DEVELOPMENT,
  HARD,
  JOURNEYS,
  attach,
  caps,
  describe,
  markdown,
  plan,
  route,
  run,
} from "../stress/canary.mjs";

const network = "some.network";

// Time that moves only when everything is waiting for it.
const clock = () => {
  let t = 0;
  const waiting = [];
  const settle = () => new Promise(setImmediate);
  return {
    now: () => t,
    sleep: (ms) => new Promise((go) => waiting.push({ at: t + ms, go })),
    drive: async (work) => {
      let done = false;
      const result = work.finally(() => (done = true));
      while (!done) {
        await settle();
        await settle();
        if (done || !waiting.length) continue;
        waiting.sort((a, b) => a.at - b.at);
        const next = waiting.shift();
        t = Math.max(t, next.at);
        next.go();
      }
      return result;
    },
  };
};

const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

// The made-up network. `bend[route]` is given each answer of that route and
// what was asked, and returns the answer to give instead, or throws.
// `latency` is how long an answer's headers take, `body` how much longer
// its body takes (or what reading it throws), and `lag` how long a view
// takes to show a write, for `sessions` and for `scenes`: all on the test's
// clock. `lose` drops one projection for good: the row of the nth session
// started, the row of the nth scene registered, or the removal of the nth
// scene's row.
const fake = ({ time, bend = {}, latency = () => 100, body = () => 0, lag = 0, lose = {} } = {}) => {
  const lagOf = typeof lag == "number" ? { sessions: lag, scenes: lag } : lag;
  const sessions = new Map();
  const accounts = new Map();
  const nodes = new Map();
  const scenes = new Map();
  const groups = new Map();
  const seen = { requests: [], passwords: new Set(), tokens: new Set() };
  const refTo = (root, service = "core") => ({ root, service, network });

  const cookieFor = (session) => {
    const context = {
      network,
      session: refTo(session.root),
      ...(session.principal && { principal: refTo(session.principal) }),
      ...(session.account && { account: refTo(session.account) }),
    };
    const token = `${encode({ kid: 3 })}.${encode({ context })}.SECRETSIGNATURE${randomUUID()}`;
    seen.tokens.add(token);
    return { context, cookies: [`access=${token}; Path=/; HttpOnly`] };
  };
  const reply = (status, body, cookies = []) => ({ status, body, cookies });
  const refused = (status, reason) =>
    // What a careless runner would repeat: an address and a token.
    reply(status, { info: { reason }, message: "for someone@example.com SECRETBODY" });

  const answer = (name, { payload, root, headers }, session, url) => {
    const strict = !["POST c.session.core/start", "GET f/public-key"].includes(name);
    if (strict && (!session || session.terminated)) return reply(401, {});
    const mine = session?.principal;
    switch (name) {
      case "POST c.session.core/start": {
        const made = {
          root: randomUUID(),
          at: time.now(),
          device: payload.device,
          hidden: sessions.size == lose.session,
        };
        sessions.set(made.root, made);
        const { context, cookies } = cookieFor(made);
        return reply(202, { context, receipt: { session: refTo(made.root) } }, cookies);
      }
      case "POST c.session.core/terminate":
        session.terminated = true;
        return reply(202, {}, ["access=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT"]);
      case "POST c.account.core/register": {
        seen.passwords.add(payload.password);
        let account = accounts.get(payload.username);
        if (account && account.root != session.account)
          return refused(409, "username-unavailable");
        if (!account) {
          account = { root: randomUUID(), principal: randomUUID(), password: payload.password };
          accounts.set(payload.username, account);
          Object.assign(session, { account: account.root, principal: account.principal });
        }
        const { context, cookies } = cookieFor(session);
        return reply(
          202,
          { context, receipt: { account: refTo(account.root), principal: refTo(account.principal) } },
          cookies
        );
      }
      case "POST c.session.core/save": {
        seen.passwords.add(payload.password);
        const account = accounts.get(payload.username);
        if (account?.password != payload.password) return refused(400, "credentials");
        Object.assign(session, { account: account.root, principal: account.principal });
        const { context, cookies } = cookieFor(session);
        return reply(202, { context, receipt: { account: refTo(account.root) } }, cookies);
      }
      case "POST c.node.system/register": {
        const key = `${session.root} ${headers.idempotency}`;
        if (!nodes.has(key)) {
          session.principal ||= randomUUID();
          const made = {
            node: refTo(randomUUID(), "system"),
            scene: refTo(randomUUID()),
            group: refTo(randomUUID()),
            principal: refTo(session.principal),
          };
          nodes.set(key, made);
          groups.set(made.group.root, { admins: [session.principal], members: [session.principal] });
          scenes.set(made.scene.root, {
            group: made.group.root,
            at: time.now(),
            hidden: scenes.size == lose.scene,
            kept: scenes.size == lose.removal,
          });
        }
        const { context, cookies } = cookieFor(session);
        return reply(202, { context, receipt: nodes.get(key) }, cookies);
      }
      case "POST c.group.core/add-principals":
      case "POST c.group.core/remove-principals": {
        const group = groups.get(root);
        if (!group.admins.includes(mine)) return reply(403, {});
        const who = payload.principals.map((principal) => principal.root);
        group.members = name.endsWith("add-principals")
          ? [...group.members, ...who]
          : group.members.filter((member) => !who.includes(member));
        group.at = time.now();
        return reply(202, {});
      }
      case "POST c.scene.core/delete": {
        const scene = scenes.get(payload.scene.root);
        if (!groups.get(scene.group).admins.includes(mine)) return reply(403, {});
        if (scene.deleted) return reply(204);
        Object.assign(scene, { deleted: true, at: time.now() });
        return reply(202, {});
      }
      case "GET f.session.core/terminated":
        return reply(200, false);
      case "GET f.principal.core/roles":
        if (!mine) return reply(403, {});
        return reply(200, [
          ...(session.account
            ? [{ id: "AccountAdmin", subject: refTo(session.account) }]
            : []),
          ...[...groups]
            .filter(([, group]) => group.admins.includes(mine))
            .map(([id]) => ({ id: "GroupAdmin", subject: refTo(id) })),
        ]);
      case "GET f/public-key":
        return new URL(url).searchParams.get("version") == "3"
          ? reply(200, { key: "some-public-key" })
          : reply(404, {});
      case "GET v.session/sessions":
        return reply(200, {
          content:
            !session.hidden && time.now() - session.at >= lagOf.sessions
              ? [{ headers: { id: session.root }, body: { device: session.device } }]
              : [],
        });
      case "GET v/scenes": {
        // A view shows what was so `lag` ago: a write since is not in it.
        const settled = ({ at }) => !at || time.now() - at >= lagOf.scenes;
        return reply(200, {
          content: [...scenes]
            .filter(([, scene]) => {
              const group = groups.get(scene.group);
              const member = group.members.includes(mine);
              const there = scene.deleted
                ? scene.kept || !settled(scene)
                : !scene.hidden && settled(scene);
              return there && (settled(group) ? member : !member || group.admins.includes(mine));
            })
            .map(([id]) => ({ headers: { id }, body: {} })),
        });
      }
    }
  };

  const transport = async (url, init) => {
    const name = `${init.method} ${new URL(url).hostname.slice(0, -network.length - 1)}${new URL(url).pathname}`;
    const sent = init.body ? JSON.parse(init.body) : {};
    const token = /access=([^;]+)/.exec(init.headers.cookie || "")?.[1];
    const session =
      token &&
      sessions.get(JSON.parse(Buffer.from(token.split(".")[1], "base64url")).context.session.root);
    const asked = { name, at: time.now(), sent, payload: sent.payload, session };
    seen.requests.push(asked);
    await time.sleep(latency(asked));
    let given = answer(name, sent, session, url);
    if (bend[name]) given = bend[name](given, asked) || given;
    return {
      status: given.status,
      headers: { getSetCookie: () => given.cookies || [] },
      // The headers are in. The body follows, as with `fetch`.
      text: async () => {
        const more = body(asked);
        if (more) await time.sleep(more);
        return given.body === undefined ? "" : JSON.stringify(given.body);
      },
    };
  };
  return { transport, seen, sessions, scenes, accounts };
};

// A whole run on the test's clock.
const canary = async (options = {}, asked = {}) => {
  const time = clock();
  const net = fake({ time, ...options });
  const { report, samples } = await time.drive(
    run({
      network,
      tag: "abc123",
      testTransport: net.transport,
      now: time.now,
      sleep: time.sleep,
      // This process's own lateness says nothing on a clock the test moves.
      loopDelay: () => () => 0,
      ...asked,
    })
  );
  return { report, samples, net, time };
};
const gate = (report, name) => report.gates[name];
const failing = (report) =>
  Object.entries(report.gates)
    .filter(([, { pass }]) => !pass)
    .map(([name]) => name);
const liveSessions = (net) => [...net.sessions.values()].filter((s) => !s.terminated).length;
const scenesLeft = (net) => [...net.scenes.values()].filter((s) => !s.deleted).length;
// The nth answer of a route, counted from 1.
const nth = (wanted, change) => {
  let count = 0;
  return (given, asked) => (++count == wanted ? change(given, asked) : given);
};
const timedOut = () => {
  throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
};

test("a ceiling is refused whatever is asked, and so is a load over its share of the 60 minutes", async () => {
  assert.deepEqual(caps(), { total: 400, rate: 1, inFlight: 10 });
  assert.deepEqual(caps({ total: HARD.total, rate: HARD.rate, inFlight: HARD.inFlight }), {
    total: 5000,
    rate: 20,
    inFlight: 50,
  });
  assert.throws(() => caps({ total: 5001, rate: 20 }), /--total 5001 is over the ceiling of 5000/);
  assert.throws(() => caps({ rate: 20.5 }), /--rate 20.5 is over the ceiling of 20/);
  assert.throws(() => caps({ inFlight: 51 }), /--in-flight 51 is over the ceiling of 50/);
  for (const bad of [{ total: 0 }, { rate: -1 }, { rate: NaN }, { total: 10.5 }, { inFlight: Infinity }])
    assert.throws(() => caps(bad));
  assert.throws(() => plan({ rate: 21 }), /ceiling/);
  // The load gets 52 of the 60 minutes: 4,396 requests at 1.4 a second take 52.3.
  assert.throws(() => plan({ total: 5000, rate: 1.4 }), /take over 52 minutes/);
  assert.equal(plan({ total: 5000, rate: 1.41 }).turns.length, 4396);
  // A rate at which a write would be read back after its 30 seconds.
  assert.throws(() => plan({ rate: 0.6 }), /too slow/);
  assert.throws(() => plan({ total: 272 }), /too small/);
  // The run itself refuses, before anything is sent.
  let sent = 0;
  await assert.rejects(
    run({ network, tag: "abc123", rate: 21, testTransport: () => sent++ }),
    /ceiling/
  );
  assert.equal(sent, 0);
});

test("the default plan is the first run's: 233 offers a second apart, 167 kept back, 3 accounts, 9 nodes, 35 sessions", () => {
  const planned = plan();
  assert.equal(planned.turns.length, 233);
  assert.equal(planned.reserve, 167);
  // With 300 the load is the same, and 67 are kept back.
  assert.deepEqual([plan({ total: 300 }).turns.length, plan({ total: 300 }).reserve], [233, 67]);
  const count = (name) => planned.instances.filter((i) => i.journey == name).length;
  assert.deepEqual(
    Object.keys(JOURNEYS).map((name) => [name, count(name), JOURNEYS[name].length]),
    [
      ["prepare", 3, 6],
      ["wrong", 3, 4],
      ["lifecycle", 9, 5],
      ["signin", 6, 5],
      ["reads", 5, 7],
      ["churn", 4, 21],
      ["node", 1, 9],
    ]
  );
  const lines = describe(planned).split("\n");
  assert.deepEqual(lines.slice(0, 3), [
    "233 requests offered at 1 a second, over 233 seconds. At most 10 waiting at once.",
    "167 more kept for reading again and cleaning up: 400 requests at most.",
    "3 accounts, 9 nodes and 35 sessions are made.",
  ]);
  assert.equal(lines.at(-233), "    0.0s  prepare 0: start");
  assert.match(lines.at(-1), /^ {2}232\.0s {2}/);
  // Every step of every journey has a turn.
  assert.equal(
    planned.turns.length,
    planned.instances.reduce((sum, i) => sum + JOURNEYS[i.journey].length, 0)
  );
  // The accounts are registered before anything signs in to one.
  assert.ok(planned.turns.slice(0, 18).every((i) => i.journey == "prepare"));

  // At four a second the offers are a quarter of a second apart.
  const fast = plan({ total: 600, rate: 4 });
  assert.equal(fast.turns.length, 436);
  assert.deepEqual(
    describe(fast).split("\n").slice(-436, -433).map((line) => line.trim().split("s ")[0]),
    ["0.0", "0.3", "0.5"]
  );

  // No more than 20 nodes, however long the run: whole rounds, so 18.
  const long = plan({ total: 5000, rate: 2 });
  const nodes = long.instances.reduce(
    (sum, i) => sum + ({ churn: 2, node: 1 }[i.journey] || 0),
    0
  );
  assert.equal(nodes, 18);
  assert.ok(long.turns.length + long.reserve == 5000 && long.reserve >= 500);
});

test("every write a view is filled from has its read in the journey: a start, a scene registered, a scene deleted", () => {
  for (const [name, steps] of Object.entries(JOURNEYS)) {
    const names = steps.map(([step]) => step);
    const count = (pattern) => names.filter((step) => pattern.test(step)).length;
    assert.equal(count(/start$/), count(/sessions view$/), `${name}: sessions`);
    assert.equal(
      count(/^(owner node|guest node|register)$/) * (name == "prepare" ? 0 : 1),
      count(/sees own scene$|^scenes view$/),
      `${name}: scenes registered`
    );
    assert.equal(count(/delete/), count(/gone$|^scenes view after$/), `${name}: scenes deleted`);
  }
});

const post = (payload, more = {}) => ({
  method: "POST",
  body: JSON.stringify({ headers: { issued: "2026-01-01T00:00:00.000Z" }, payload, ...more }),
});
const at = (host, pathname) => `https://${host}.${network}/${pathname}`;
const uuid = "0b8f6b52-6a51-4a0e-9c59-3f0f7d1f2a10";
const someRef = { root: uuid, service: "core", network };
const credentials = { username: "stress-abc123-0", password: "a".repeat(24) };

test("only requests on the list are sent: one that sends mail or a text is refused", () => {
  assert.equal(
    route(network, at("c.session.core", "save"), post(credentials)),
    "POST c.session.core/save"
  );
  for (const [host, pathname, payload] of [
    ["c.session.core", "save", { email: "someone@example.com" }],
    ["c.session.core", "save", { ...credentials, email: "someone@example.com" }],
    ["c.account.core", "add-email", { email: "someone@example.com" }],
    ["c.account.core", "recover-password", { username: "u", newPassword: "p" }],
    ["c.account.core", "enable-email-factor", {}],
    ["c.challenge.core", "issue", {}],
    ["c.sms.comms", "send", { to: "+10000000000" }],
    ["c.email.comms", "send-auth-code", {}],
  ])
    assert.throws(
      () => route(network, at(host, pathname), post(payload)),
      (error) => error.kind == "refused" && !/@|\+1/.test(error.message),
      `${host}/${pathname}`
    );
  // Another network's host, whatever the route.
  assert.throws(() =>
    route(network, "https://c.session.core.other.network/terminate", post({}))
  );
  assert.ok(!Object.keys(ALLOWED).some((name) => /email|sms|comms|challenge|recover/.test(name)));
});

test("a request is refused for any key or value the journeys do not send, however deep", () => {
  const ok = [
    ["c.session.core", "start", post({ device: { type: "desktop", platform: "browser", agent: "blossm-e2e" } })],
    ["c.session.core", "terminate", post({})],
    ["c.account.core", "register", post(credentials)],
    ["c.scene.core", "delete", post({ scene: someRef })],
    ["c.group.core", "add-principals", post({ principals: [{ ...someRef, roles: ["GroupMember"] }] }, { root: uuid })],
    ["c.group.core", "remove-principals", post({ principals: [someRef] }, { root: uuid })],
    [
      "c.node.system",
      "register",
      {
        method: "POST",
        body: JSON.stringify({
          headers: { issued: "x", idempotency: "e2e-stress-abc123-node0-me" },
          payload: { network: "stress-abc123-node0-me.e2e.example.com" },
        }),
      },
    ],
    ["f", "public-key?version=3", { method: "GET" }],
    ["v", "scenes", { method: "GET" }],
  ];
  for (const [host, pathname, init] of ok) route(network, at(host, pathname), init);

  const bad = [
    // A reference with one key too many, one too few, or a root that is none.
    ["c.scene.core", "delete", post({ scene: { ...someRef, email: "someone@example.com" } })],
    ["c.scene.core", "delete", post({ scene: { root: uuid, service: "core" } })],
    ["c.scene.core", "delete", post({ scene: { ...someRef, root: "not-a-root" } })],
    ["c.scene.core", "delete", post({ scene: { ...someRef, root: [uuid] } })],
    ["c.scene.core", "delete", post({ scene: someRef }, { root: uuid })],
    ["c.group.core", "add-principals", post({ principals: [{ ...someRef, note: "x" }] }, { root: uuid })],
    ["c.group.core", "add-principals", post({ principals: [{ ...someRef, roles: ["AccountAdmin"] }] }, { root: uuid })],
    ["c.group.core", "add-principals", post({ principals: [someRef, someRef] }, { root: uuid })],
    ["c.group.core", "add-principals", post({ principals: [someRef] })],
    ["c.group.core", "add-principals", post({ principals: [someRef] }, { root: "some-group" })],
    ["c.session.core", "start", post({ device: { type: "desktop", platform: "browser", agent: "x", email: "y" } })],
    ["c.session.core", "start", post({ device: { type: "desktop", platform: "browser", agent: { a: 1 } } })],
    ["c.session.core", "terminate", post({ anything: 1 })],
    ["c.session.core", "terminate", post({}, { options: {} })],
    ["c.account.core", "register", post({ ...credentials, username: "someone@example.com" })],
    ["c.account.core", "register", post({ ...credentials, password: { $ne: "" } })],
    ["c.node.system", "register", post({ network: "stress-abc123-x.e2e.example.com" })],
    [
      "c.node.system",
      "register",
      {
        method: "POST",
        body: JSON.stringify({
          headers: { issued: "x", idempotency: "e2e-stress-abc123-x" },
          payload: { network: "example.com" },
        }),
      },
    ],
    ["c.session.core", "terminate?force=1", post({})],
    ["f", "public-key?version=3&other=1", { method: "GET" }],
    ["f", "public-key?version=abc", { method: "GET" }],
    ["v", "scenes?limit=10000", { method: "GET" }],
    ["v", "scenes", { method: "GET", body: "{}" }],
    ["f.session.core", `terminated/${uuid}`, { method: "GET" }],
  ];
  for (const [host, pathname, init] of bad)
    assert.throws(
      () => route(network, at(host, pathname), init),
      (error) => error.kind == "refused",
      `${host}/${pathname} ${init.body}`
    );
});

test("a reference is sent back as its three parts alone, and one that is malformed is not sent at all", async () => {
  // Every receipt of a node carries more than a reference has.
  const padded = await canary({
    bend: {
      "POST c.node.system/register": (given) => {
        const other = structuredClone(given);
        for (const part of ["scene", "group", "principal"])
          Object.assign(other.body.receipt[part], { email: "someone@example.com", extra: { deep: true } });
        return other;
      },
    },
  });
  assert.deepEqual(failing(padded.report), []);
  const sentBack = padded.net.seen.requests.filter(({ name }) =>
    /delete|principals/.test(name)
  );
  assert.equal(sentBack.length, 9 + 4 * 3);
  assert.ok(!JSON.stringify(sentBack.map(({ sent }) => sent)).match(/email|extra|deep/));
  for (const { payload } of sentBack)
    for (const reference of payload.principals || [payload.scene])
      assert.deepEqual(Object.keys(reference).filter((key) => key != "roles"), ["root", "service", "network"]);

  // One receipt names a scene by something that is no root.
  const malformed = await canary({
    bend: {
      "POST c.node.system/register": nth(1, (given) => {
        const other = structuredClone(given);
        other.body.receipt.scene.root = "../../somewhere";
        return other;
      }),
    },
  });
  assert.deepEqual(failing(malformed.report), ["invariant violations", "ran to its end"]);
  assert.equal(malformed.report.failures[0].detail, "the scene in the answer is not a reference");
  assert.ok(!JSON.stringify(malformed.net.seen.requests.map(({ sent }) => sent)).includes("somewhere"));
});

test("a journey that tries to send mail is stopped before the request leaves, and the run with it", async () => {
  const [name, real] = JOURNEYS.lifecycle[1];
  JOURNEYS.lifecycle[1] = [
    name,
    (w, m) => m.me.command("session.core", "save", { email: "someone@example.com" }),
  ];
  try {
    const { report, net } = await canary();
    assert.ok(!net.seen.requests.some(({ payload }) => payload?.email));
    assert.equal(gate(report, "requests the run refused to send").count, 1);
    assert.equal(report.abort, "a request was refused before it was sent");
    assert.match(report.failures[0].detail, /^not a request this run may send: POST c\.session\.core\/save$/);
    assert.equal(report.clientPassed, false);
    assert.equal(liveSessions(net), 0);
  } finally {
    JOURNEYS.lifecycle[1] = [name, real];
  }
});

test("a clean run passes every client gate, waits two minutes for the queues, and is still not a pass", async () => {
  const { report, samples, net, time } = await canary();
  assert.deepEqual(failing(report), []);
  // The client gates alone are not the verdict.
  assert.deepEqual(
    [report.clientPassed, report.incomplete, report.passed],
    [true, true, false]
  );
  assert.match(markdown({ ...report, commit: "abcdef" }), /^# Stress canary abc123: INCOMPLETE: the client gates passed, the owner's queue evidence is missing\n/);
  assert.ok(report.missing[0].startsWith("queue backlog and dead letters"));
  // Two minutes after the last request, with nothing sent in them.
  assert.equal(net.seen.requests.at(-1).at, 232000);
  assert.equal(time.now(), 232100 + 120000);
  assert.equal(report.evidence.drainedSeconds, 120);
  assert.equal(Date.parse(report.evidence.to) - Date.parse(report.evidence.lastRequestAt), 120000);
  assert.equal(Date.parse(report.evidence.to) - Date.parse(report.evidence.from), 352100);
  assert.equal(report.evidence.owner, null);

  assert.equal(report.abort, null);
  assert.equal(report.achieved.requests, 233);
  assert.equal(report.requests.total, 233);
  assert.ok(Math.abs(report.achieved.perSecond - 1) < 0.01);
  // Refused as they should be: 9 old tokens, 5 with no principal, 5 with no
  // token, 4 guests, 3 wrong passwords.
  assert.deepEqual(report.requests.byStatus, { "2xx": 207, "4xx": 26 });
  assert.equal(report.convergence.readAgain, 0);
  assert.deepEqual(report.cleanup, { scenes: 0, sessions: 0, left: [], unanswered: 0 });
  assert.deepEqual(
    { accounts: report.residue.accounts, sessions: report.residue.sessions, nodes: report.residue.nodes },
    { accounts: 3, sessions: 35, nodes: 9 }
  );
  assert.equal(net.sessions.size, 35);
  assert.equal(net.scenes.size, 9);
  assert.equal(liveSessions(net), 0);
  assert.equal(scenesLeft(net), 0);
  // Every request was one on the list, and one request was made per step.
  assert.ok(samples.every((sample) => sample.route in ALLOWED));
  assert.equal(net.seen.requests.length, samples.length);
  // Open loop: request i left at second i, though each took a tenth.
  assert.deepEqual(
    net.seen.requests.map(({ at }) => at),
    samples.map((_, index) => index * 1000)
  );
  assert.equal(report.steps["lifecycle: start"].latency.count, 9);
  assert.equal(report.steps["lifecycle: start"].latency.p99, 100);
});

test("each session started and each scene registered or deleted is read back: any one that never shows fails the run", async () => {
  // One projection is dropped in each run: every one of them in turn.
  for (const [what, count] of [["session", 35], ["scene", 9], ["removal", 9]])
    for (let n = 0; n < count; n++) {
      const { report } = await canary({ lose: { [what]: n } });
      assert.deepEqual(
        [failing(report), gate(report, "lost accepted operations").count, report.incomplete],
        [["lost accepted operations", "ran to its end"], 1, false],
        `${what} ${n}`
      );
    }
});

test("a write has 30 seconds from its answer to show, and only a read answered by then proves it did", async () => {
  // The first session: started at 0 and answered at 100, so its 30 seconds
  // end at 30,100. Its row is read at its turn, 2.9 seconds after the
  // write, then each time the write is twice as old, then a tenth of a
  // second before the end, which is how long the read before took, and
  // last at the end.
  const firstReads = (samples) =>
    samples.filter((s) => s.journey == "prepare" && s.instance == 0 && s.step == "sessions view");

  // A row that shows 30 seconds after the write, to the read answered at
  // that moment: proven.
  const inTime = await canary({ lag: { sessions: 30000, scenes: 0 } });
  assert.deepEqual(failing(inTime.report), []);
  assert.deepEqual(firstReads(inTime.samples).map((s) => s.started), [3000, 5900, 11700, 23300, 30000]);
  assert.equal(firstReads(inTime.samples).at(-1).headers, 100);

  // A millisecond later it is first shown by the read sent at the end,
  // which is answered after it: that read cannot say the row was in time.
  const after = await canary({ lag: { sessions: 30001, scenes: 0 } });
  assert.deepEqual(failing(after.report), ["readbacks too late to prove their 30 seconds"]);
  assert.equal(gate(after.report, "readbacks too late to prove their 30 seconds").count, 35);
  const reads = firstReads(after.samples);
  assert.deepEqual(reads.map((s) => s.started), [3000, 5900, 11700, 23300, 30000, 30100]);
  assert.deepEqual(reads.map((s) => s.outcome), [...reads.slice(1).map(() => "pending"), "unproven"]);
  assert.equal(reads.at(-1).detail, "shown by a read answered 30.1 seconds after its write");

  // Not shown to the read sent at the end either: lost.
  const late = await canary({ lag: { sessions: 30101, scenes: 0 } });
  assert.deepEqual(failing(late.report), ["lost accepted operations", "ran to its end"]);
  assert.equal(gate(late.report, "lost accepted operations").count, 35 - 4);
  assert.equal(firstReads(late.samples).at(-1).outcome, "lost");
  assert.match(firstReads(late.samples).at(-1).detail, /^30 seconds after its write/);
});

test("a read sent in time and answered late proves nothing, though the row was there", async () => {
  // Every read of the sessions view takes 31 seconds to answer.
  const { report, samples } = await canary(
    { latency: ({ name }) => (name == "GET v.session/sessions" ? 31000 : 100) },
    { inFlight: 50 }
  );
  assert.deepEqual(failing(report), ["readbacks too late to prove their 30 seconds"]);
  assert.equal(gate(report, "readbacks too late to prove their 30 seconds").count, 35);
  assert.ok(samples.filter((s) => s.outcome == "unproven").every((s) => s.status == 200));
});

test("a read whose headers are in time and whose body is not proves nothing: the row is in the body", async () => {
  // Every read of the sessions view answers its headers in a tenth of a
  // second and its body 31 seconds later.
  const { report, samples } = await canary(
    { body: ({ name }) => (name == "GET v.session/sessions" ? 31000 : 0) },
    { inFlight: 50 }
  );
  assert.deepEqual(failing(report), ["readbacks too late to prove their 30 seconds"]);
  assert.equal(gate(report, "readbacks too late to prove their 30 seconds").count, 35);
  const unproven = samples.filter((s) => s.outcome == "unproven");
  assert.ok(unproven.every((s) => s.status == 200 && s.headers == 100 && s.body == 31100));
  // The first: written at 100, read at 3,000, its headers in at 3,100 and
  // its body at 34,100, which is 34 seconds after the write.
  assert.equal(unproven[0].detail, "shown by a read answered 34.0 seconds after its write");
});

test("the read before the last is sent as long before the end as the one before it took, body and all", async () => {
  // A row that shows after 26 seconds, behind reads whose bodies take 4
  // seconds more than their headers.
  const { report, samples } = await canary({
    lag: { sessions: 26000, scenes: 0 },
    body: ({ name }) => (name == "GET v.session/sessions" ? 4000 : 0),
  });
  const reads = samples.filter((s) => s.journey == "prepare" && s.instance == 0 && s.step == "sessions view");
  // Written at 100, so the end is 30,100. Each read takes 4.1 seconds: the
  // second is sent when the first is read whole, the third when the write
  // is twice as old, and the one that can still prove at 26,000, to be
  // read whole at the end.
  assert.deepEqual(reads.map((s) => s.started), [3000, 7100, 14100, 26000]);
  assert.deepEqual([reads.at(-1).body, reads.at(-1).outcome], [4100, "ok"]);
  assert.deepEqual(failing(report), []);
});

test("a read that comes after its write's 30 seconds proves nothing, and is counted as that", async () => {
  // A scene shows at the last moment, so the read after it, of the role the
  // same registration gave, is answered after the 30 seconds.
  const { report, samples } = await canary({ lag: { sessions: 0, scenes: 30000 } });
  assert.deepEqual(failing(report), ["readbacks too late to prove their 30 seconds"]);
  assert.equal(gate(report, "readbacks too late to prove their 30 seconds").count, 9);
  assert.ok(samples.filter((s) => s.outcome == "unproven").every((s) => /roles$/.test(s.step)));
  assert.match(report.failures[0].detail, /^shown by a read answered 3\d\.\d seconds after its write$/);
  assert.equal(report.clientPassed, false);
});

test("offers leave on time when answers are slow, and latency is counted from when a request was due", async () => {
  // Every answer takes 2.5 seconds, and the first takes 4: longer than the
  // 3 seconds to its journey's next turn.
  let first = true;
  const { report, samples, net } = await canary({
    latency: () => (first ? ((first = false), 4000) : 2500),
  });
  assert.equal(report.clientPassed, true);
  // The offers leave one a second while others are out. Only the fourth
  // waits, a second, for its own journey's first answer.
  assert.deepEqual(
    net.seen.requests.slice(0, 6).map(({ at }) => at),
    [0, 1000, 2000, 4000, 4000, 5000]
  );
  assert.ok(report.achieved.inFlightHigh >= 3 && report.achieved.inFlightHigh <= 10);
  const [, , , late, onTime] = samples;
  // Due at 3 seconds, sent at 4 when the answer before it came, answered at
  // 6.5: 3.5 seconds late to whoever waited from when it was due.
  assert.deepEqual(
    [late.planned, late.started, late.service, late.latency],
    [3000, 4000, 2500, 3500]
  );
  assert.deepEqual(
    [onTime.planned, onTime.started, onTime.service, onTime.latency],
    [4000, 4000, 2500, 2500]
  );
  assert.equal(report.steps["prepare: sessions view"].latency.max, 3500);
  assert.equal(report.steps["prepare: sessions view"].service.max, 2500);
});

test("a request is out until its body is read whole: slow bodies count as waiting and are timed", async () => {
  // Headers in a tenth of a second, the body 2.5 seconds after.
  const slow = await canary({ body: () => 2500 });
  assert.equal(slow.report.clientPassed, true);
  assert.equal(slow.report.achieved.inFlightHigh, 3);
  assert.deepEqual(
    [slow.samples[0].headers, slow.samples[0].body, slow.samples[0].service],
    [100, 2600, 2600]
  );
  // With room for two, the third offer finds two bodies still out.
  const full = await canary({ body: () => 60000 }, { inFlight: 2 });
  assert.equal(full.report.abort, "2 requests were waiting for an answer, the limit");
  assert.deepEqual(full.samples.slice(0, 2).map((s) => s.status), [202, 202]);
  assert.equal(full.report.achieved.inFlightHigh, 2);
});

test("a read sent again is held to the same limit: it is not sent while as many bodies are out as may be", async () => {
  // Room for two. The first session's row is not shown at 3 seconds, so it
  // is read again at 5.9. The reads of the next two, sent at 4 and 5
  // seconds, have bodies that take 5 seconds: both are out at 5.9.
  const { report, samples, net } = await canary(
    {
      lag: { sessions: 20000, scenes: 0 },
      body: ({ name, at }) =>
        name == "GET v.session/sessions" && at >= 4000 && at <= 5000 ? 5000 : 0,
    },
    { inFlight: 2 }
  );
  assert.equal(report.abort, "2 requests were waiting for an answer, the limit");
  assert.equal(report.achieved.inFlightHigh, 2);
  const refused = samples.filter((s) => s.outcome == "full");
  assert.deepEqual(
    refused.map((s) => [s.phase, s.journey, s.instance, s.step, s.planned, s.started]),
    [["poll", "prepare", 0, "sessions view", 5900, undefined]]
  );
  // It never left: the network saw the first read of each and no more.
  assert.equal(net.seen.requests.filter(({ name }) => name == "GET v.session/sessions").length, 3);
  assert.equal(report.clientPassed, false);
  assert.equal(liveSessions(net), 0);
});

test("a body that never comes whole is a request with no answer, and three stop the run", async () => {
  const { report, samples } = await canary({ body: timedOut });
  assert.equal(report.abort, "3 requests with no answer");
  assert.deepEqual(samples.slice(0, 3).map((s) => [s.status, s.outcome, s.detail]), [
    [202, "timeout", "the body timed out"],
    [202, "timeout", "the body timed out"],
    [202, "timeout", "the body timed out"],
  ]);
  assert.equal(report.achieved.offers, 3);
  // The cookie came with the headers, so each session is held and its
  // ending is tried: those three get no whole answer either.
  assert.equal(gate(report, "requests with no answer").count, 6);
  assert.equal(report.cleanup.left.length, 3);
  // Nothing is left counted as out.
  assert.equal(report.achieved.inFlightHigh, 1);
});

test("one unexpected 5xx fails its gate and the run goes on", async () => {
  const { report, net } = await canary({
    bend: { "GET f.session.core/terminated": nth(2, () => ({ status: 503, body: {} })) },
  });
  assert.deepEqual(failing(report), ["unexpected 5xx", "ran to its end"]);
  assert.equal(gate(report, "unexpected 5xx").count, 1);
  assert.equal(report.abort, null);
  // The journey it broke is not gone on with, and its session is ended.
  assert.ok(report.achieved.turnsNotSent > 0);
  assert.equal(report.cleanup.sessions, 1);
  assert.equal(liveSessions(net), 0);
  assert.equal(report.failures[0].outcome, "5xx");
  // A run that failed does not wait for the queues, and is not incomplete.
  assert.deepEqual([report.evidence.drainedSeconds, report.incomplete, report.passed], [0, false, false]);
  assert.match(markdown(report), /^# Stress canary abc123: FAILED\n/);
});

test("a sign-in that does not find a registered account is a lost operation", async () => {
  const { report } = await canary({
    bend: {
      "POST c.session.core/save": nth(1, () => ({
        status: 400,
        body: { info: { reason: "credentials" } },
      })),
    },
  });
  assert.deepEqual(failing(report), ["lost accepted operations", "ran to its end"]);
});

test("asking again and getting another node is a duplicate effect", async () => {
  const { report, net } = await canary({
    bend: {
      "POST c.node.system/register": (given, { session }) => {
        // The second answer to the session of a `node` journey.
        session.asked = (session.asked || 0) + 1;
        const other = structuredClone(given.body);
        other.receipt.node.root = randomUUID();
        return session.asked == 2 ? { ...given, body: other } : given;
      },
    },
  });
  assert.deepEqual(failing(report), ["duplicate logical effects", "ran to its end"]);
  assert.equal(gate(report, "duplicate logical effects").count, 1);
  // What the broken journey made is cleaned up all the same.
  assert.equal(report.cleanup.scenes, 1);
  assert.equal(scenesLeft(net), 0);
  assert.equal(liveSessions(net), 0);
});

test("an ended session's token that still works, and a wrong password that signs in, are unauthorized successes", async () => {
  const { report } = await canary({
    bend: {
      "GET f.session.core/terminated": (given) =>
        given.status == 401 ? { status: 200, body: false } : given,
      "GET v.session/sessions": (given) =>
        given.status == 401 ? { status: 200, body: { content: [] } } : given,
      "POST c.session.core/save": (given) =>
        given.status == 400 ? { status: 202, body: { receipt: {}, context: {} } } : given,
    },
  });
  assert.deepEqual(failing(report), ["unauthorized successes", "ran to its end"]);
  // 9 old tokens, 5 requests with no token, 3 wrong passwords.
  assert.equal(gate(report, "unauthorized successes").count, 17);
});

test("a request that is never answered fails its gate", async () => {
  const { report } = await canary({
    bend: { "POST c.session.core/terminate": nth(4, timedOut) },
  });
  assert.deepEqual(failing(report), ["requests with no answer", "ran to its end"]);
  assert.equal(report.failures[0].detail, "timeout");
  assert.equal(report.requests.byStatus["no answer"], 1);
  assert.equal(report.cleanup.unanswered, 1);
});

test("three unexpected 5xx stop the offers, what is out is waited for, and the sessions are still ended", async () => {
  const { report, samples, net } = await canary({
    bend: { "GET f.session.core/terminated": () => ({ status: 500, body: {} }) },
  });
  assert.equal(report.abort, "3 unexpected 5xx answers");
  assert.equal(report.clientPassed, false);
  assert.equal(gate(report, "unexpected 5xx").count, 3);
  assert.ok(report.achieved.offers < report.offered.requests);
  // Nothing was offered after the stop: the last load request left within a
  // second of the third 5xx.
  const load = samples.filter((s) => s.phase == "load");
  const third = load.filter((s) => s.outcome == "5xx")[2];
  assert.ok(load.at(-1).planned <= third.planned + 1000);
  assert.ok(load.every((s) => s.started <= third.started + third.service));
  // Cleanup ran after the stop.
  const cleanup = samples.filter((s) => s.phase == "cleanup");
  assert.ok(cleanup.length > 0);
  assert.equal(report.cleanup.sessions + report.cleanup.scenes, cleanup.length);
  assert.equal(liveSessions(net), 0);
  assert.equal(scenesLeft(net), 0);
});

test("requests piling up to the limit stop the offers", async () => {
  const { report, net } = await canary({ latency: () => 60000 }, { inFlight: 3 });
  assert.match(report.abort, /^3 requests were waiting for an answer, the limit/);
  assert.equal(report.achieved.inFlightHigh, 3);
  assert.equal(report.achieved.offers, 3);
  assert.equal(report.clientPassed, false);
  assert.equal(liveSessions(net), 0);
});

test("a limit of the address stops the run at once: the mix must not reach one", async () => {
  const { report, net } = await canary({
    bend: {
      "POST c.account.core/register": nth(2, () => ({
        status: 409,
        body: { info: { reason: "requests" } },
      })),
    },
  });
  assert.match(report.abort, /^a limit of the address was reached/);
  assert.equal(gate(report, "limit refusals the mix caused").count, 1);
  assert.ok(report.achieved.offers < 12);
  assert.equal(liveSessions(net), 0);
});

test("views that show a write late are read again, and the run still passes", async () => {
  // A few views are slow: the sessions' rows of the first journeys.
  let reads = 0;
  const some = await canary({
    bend: {
      "GET v.session/sessions": (given, { session, at }) =>
        ++reads <= 40 && at - session.at < 12000 ? { status: 200, body: { content: [] } } : given,
    },
  });
  assert.deepEqual(failing(some.report), []);
  assert.ok(some.report.convergence.readAgain > 10);
  assert.equal(
    some.report.convergence.readAgain,
    some.samples.filter((s) => s.phase == "poll").length
  );
  assert.ok(some.report.requests.total <= 400);

  // Every view is slow. The 167 kept back are room to read each again.
  const { report, net } = await canary({ lag: 12000 });
  assert.deepEqual(failing(report), []);
  // Each of the 70 readbacks at least once.
  assert.ok(report.convergence.readAgain >= 70);
  assert.equal(liveSessions(net), 0);
  assert.equal(scenesLeft(net), 0);
});

test("when reading again would use what is kept for cleaning up, the run says it could not prove, and sends nothing over its total", async () => {
  // Every view is slow and the total is 300: 70 reads to send again, and
  // 67 requests kept back.
  const { report, samples, net } = await canary({ lag: 12000 }, { total: 300 });
  assert.deepEqual(failing(report), ["readbacks too late to prove their 30 seconds"]);
  assert.ok(
    samples
      .filter((s) => s.outcome == "unproven")
      .every((s) => s.detail == "not read again: the requests left are for cleaning up")
  );
  assert.ok(report.requests.total <= 300);
  assert.equal(gate(report, "requests the run refused to send").count, 0);
  assert.equal(liveSessions(net), 0);
  assert.equal(scenesLeft(net), 0);
});

test("the load stops when its 52 minutes are up, and the whole run ends inside 60", async () => {
  // A plan of 51 minutes 58 seconds, and answers that take 25 seconds: each
  // journey's steps fall further and further behind their turns.
  const { report, samples, time } = await canary(
    { latency: () => 25000 },
    { total: 5000, rate: 1.41, inFlight: 50 }
  );
  assert.equal(report.abort, "the 52 minutes a run's load gets were up");
  // No step was begun after the 52 minutes, and cleaning up had its 5.
  assert.ok(samples.every((s) => s.phase != "load" || s.started == undefined || s.started < 52 * 60000));
  assert.ok(samples.at(-1).started < 57 * 60000);
  assert.ok(report.cleanup.left.some((line) => /not tried/.test(line)));
  assert.ok(time.now() <= 60 * 60000);
  assert.ok(Date.parse(report.endedAt) - Date.parse(report.startedAt) <= 60 * 60000);
});

test("cleaning up gets 5 minutes: what is not tried by then is listed", async () => {
  // The run is stopped with sessions held, and each ending takes 100 seconds.
  let failed = 0;
  const { report, samples, net } = await canary({
    bend: { "GET f/public-key": () => (failed++, { status: 500, body: {} }) },
    latency: ({ name }) =>
      name == "POST c.session.core/terminate" && failed >= 3 ? 100000 : 100,
  });
  assert.equal(report.abort, "3 unexpected 5xx answers");
  const cleanup = samples.filter((s) => s.phase == "cleanup");
  assert.equal(cleanup.filter((s) => s.step == "cleanup session").length, 3);
  assert.ok(cleanup.at(-1).started - cleanup[0].started < 5 * 60000);
  const notTried = report.cleanup.left.filter((line) => /not tried: the 5 minutes/.test(line));
  assert.equal(notTried.filter((line) => /a session/.test(line)).length, liveSessions(net));
  assert.equal(notTried.filter((line) => /a scene/.test(line)).length, scenesLeft(net));
  assert.ok(liveSessions(net) > 0);
});

const evidenceFor = (report, counts = {}) => ({
  window: { from: report.evidence.from, to: report.evidence.to },
  subscriptions: {
    "scenes-projection": { backlog: 0, deadLetters: null },
    "core-command": { backlog: 0, deadLetters: 0, ...counts },
  },
  queues: { "core-group": { backlog: 0, deadLetters: null } },
});

test("the owner's evidence makes the verdict: all zero passes, anything else fails, and a failed run stays failed", async () => {
  const { report } = await canary();
  // The window evidence is for is the report's own start and end.
  assert.deepEqual([report.evidence.from, report.evidence.to], [report.startedAt, report.endedAt]);
  const passed = attach(report, evidenceFor(report));
  assert.deepEqual([passed.passed, passed.incomplete, passed.clientPassed], [true, false, true]);
  assert.match(markdown(passed), /^# Stress canary abc123: passed\n/);
  // Backlog and forwards have a row each, and what has no dead letters is
  // counted as that, not as a zero.
  assert.match(markdown(passed), /\| backlog after the drain, of 2 subscriptions and 1 queues \| 0 \| pass \|/);
  assert.match(
    markdown(passed),
    /\| Pub\/Sub dead-letter forwards during the evidence window, of the 1 subscriptions with a dead-letter policy \(not applicable to 2 subscriptions and queues\) \| 0 \| pass \|/
  );
  assert.ok(!passed.missing.some((line) => line.startsWith("queue backlog")));
  // What no evidence shows stays said, once.
  assert.equal(passed.missing.filter((line) => line.startsWith("Cloud Tasks retry exhaustion")).length, 1);
  assert.match(markdown(passed), /- Cloud Tasks retry exhaustion: a task that runs out of tries is deleted/);
  // Null is kept as null.
  assert.deepEqual(passed.evidence.owner.queues, { "core-group": { backlog: 0, deadLetters: null } });
  assert.deepEqual(passed.evidence.owner.subscriptions["scenes-projection"], { backlog: 0, deadLetters: null });

  for (const [counts, rows] of [
    [{ backlog: 2 }, /queues \| 2 \| FAIL \|\n.*queues\) \| 0 \| pass \|/],
    [{ deadLetters: 1 }, /queues \| 0 \| pass \|\n.*queues\) \| 1 \| FAIL \|/],
    // Never added up into one count.
    [{ backlog: 2, deadLetters: 3 }, /queues \| 2 \| FAIL \|\n.*queues\) \| 3 \| FAIL \|/],
  ]) {
    const failed = attach(report, evidenceFor(report, counts));
    assert.deepEqual([failed.passed, failed.incomplete], [false, false]);
    assert.match(markdown(failed), /^# Stress canary abc123: FAILED: the owner's evidence shows backlog or dead letters\n/);
    assert.match(markdown(failed), rows);
  }
  // A backlog where dead letters do not apply still fails.
  const waiting = evidenceFor(report);
  waiting.queues["core-group"].backlog = 1;
  assert.equal(attach(report, waiting).passed, false);

  // A name is only ever a key: `__proto__` among them is refused as a name,
  // and changes nothing.
  const proto = JSON.parse(
    JSON.stringify(evidenceFor(report)).replace('"core-group"', '"__proto__"')
  );
  assert.ok(Object.hasOwn(proto.queues, "__proto__"));
  const kept = attach(report, proto);
  assert.deepEqual(Object.keys(kept.evidence.owner.queues), ["__proto__"]);
  assert.ok(Object.hasOwn(kept.evidence.owner.queues, "__proto__"));
  assert.equal(Object.getPrototypeOf(kept.evidence.owner.queues), Object.prototype);
  assert.equal({}.backlog, undefined);
  const protoBacklog = structuredClone(proto);
  Object.defineProperty(protoBacklog.queues, "__proto__", {
    value: { backlog: 5, deadLetters: null },
    enumerable: true,
  });
  assert.equal(attach(report, protoBacklog).passed, false);

  // Evidence that does not cover the run and its drain, or is not whole.
  const good = evidenceFor(report);
  const early = new Date(Date.parse(report.evidence.to) - 1).toISOString();
  for (const bad of [
    { ...good, window: { from: good.window.from, to: early } },
    { ...good, window: {} },
    { ...good, subscriptions: {} },
    { ...good, queues: undefined },
    // Null is for dead letters that do not apply, and for nothing else: a
    // field left out, a backlog, or a reading that was not made.
    { ...good, queues: { q: { backlog: 0 } } },
    { ...good, queues: { q: { backlog: 0, deadLetters: undefined } } },
    { ...good, queues: { q: { backlog: null, deadLetters: null } } },
    { ...good, subscriptions: { s: { backlog: null, deadLetters: 0 } } },
    { ...good, subscriptions: { s: { deadLetters: null } } },
    { ...good, subscriptions: { s: { backlog: 0 } } },
    { ...good, subscriptions: { s: { backlog: 0, deadLetters: "n/a" } } },
    { ...good, subscriptions: { s: { backlog: 0, deadLetters: -1 } } },
    { ...good, subscriptions: { s: { backlog: 0, deadLetters: 0.5 } } },
    { ...good, subscriptions: { s: { backlog: 2 ** 53, deadLetters: 0 } } },
    // A queue has no dead letters to count.
    { ...good, queues: { q: { backlog: 0, deadLetters: 0 } } },
    { ...good, queues: { q: { backlog: "0", deadLetters: null } } },
    { ...good, queues: { q: { backlog: -1, deadLetters: null } } },
    { ...good, queues: { "someone@example.com": { backlog: 0, deadLetters: null } } },
    {},
    null,
  ])
    assert.throws(() => attach(report, bad), /^Error: The evidence is not usable/);
  // Only names and counts are taken.
  const noted = attach(report, { ...good, note: "someone@example.com", window: { ...good.window, by: "x" } });
  assert.ok(!JSON.stringify(noted).includes("@"));

  const broken = await canary({
    bend: { "GET f.session.core/terminated": nth(2, () => ({ status: 503, body: {} })) },
  });
  assert.equal(attach(broken.report, evidenceFor(broken.report)).passed, false);
});

test("nothing written of a run holds a token, a password or an address", async () => {
  // A run where much went wrong, against answers that carry an address and
  // a marked text, and tokens with a marked signature.
  const { report, samples, net } = await canary({
    lag: 4000,
    bend: {
      "POST c.session.core/save": nth(3, () => ({
        status: 400,
        body: { info: { reason: "someone@example.com" }, message: "SECRETBODY" },
      })),
      "GET f.principal.core/roles": nth(9, () => ({
        status: 500,
        body: "SECRETBODY someone@example.com",
      })),
      "POST c.node.system/register": nth(3, () => {
        throw new TypeError("fetch failed for someone@example.com SECRETBODY");
      }),
    },
  });
  assert.equal(report.clientPassed, false);
  assert.ok(net.seen.passwords.size >= 6 && net.seen.tokens.size > 30);
  const written = [
    JSON.stringify({ ...report, commit: "abcdef", dirty: false }),
    markdown(report),
    samples.map((sample) => JSON.stringify(sample)).join("\n"),
  ].join("\n");
  assert.ok(!written.includes("@"), "an address");
  assert.ok(!written.includes("SECRET"), "a token or an answer's text");
  assert.ok(!written.includes(String.fromCharCode(0xb7)));
  for (const password of net.seen.passwords) assert.ok(!written.includes(password), "a password");
  for (const token of net.seen.tokens)
    for (const part of token.split(".")) assert.ok(!written.includes(part), "a token");
  // People are named by the run's tag and a number.
  assert.match(written, /stress-abc123-\*/);
});

// From here on, the real thing where the model would only agree with the
// runner.

// `fetch` itself against a server on this machine that answers the headers
// of every request at once and never ends the body. Nothing leaves the
// machine.
const stalling = async (use) => {
  const server = http.createServer((request, response) => {
    request.resume();
    response.writeHead(202, { "content-type": "application/json" });
    response.write('{"context":');
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  let arrived = 0;
  server.on("request", () => arrived++);
  try {
    return await use(
      (url, init) => fetch(`http://127.0.0.1:${port}${new URL(url).pathname}`, init),
      () => arrived
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

test("with the real fetch: headers that arrive do not end a request, and a stalled body is a timeout that stops the run", async () => {
  await stalling(async (testTransport, arrived) => {
    // Twenty a second, and a body gets 0.4 seconds.
    const { report, samples } = await run({ network, tag: "abc123", testTransport, rate: 20, total: 300, timeout: 400 });
    assert.equal(arrived(), 3);
    assert.equal(report.abort, "3 requests with no answer");
    assert.deepEqual(
      samples.map((s) => [s.status, s.outcome, s.detail]),
      [1, 2, 3].map(() => [202, "timeout", "the body timed out"])
    );
    // All three had their headers and were still out together.
    assert.ok(samples.every((s) => s.headers < 300 && s.service >= 300 && s.body == undefined));
    assert.equal(report.achieved.inFlightHigh, 3);
    assert.equal(report.clientPassed, false);
  });
  await stalling(async (testTransport, arrived) => {
    // Room for two: the third offer, 0.1 seconds in, finds both still out
    // though both have answered their headers.
    const { report, samples } = await run({ network, tag: "abc123", testTransport, rate: 20, total: 300, timeout: 400, inFlight: 2 });
    assert.equal(report.abort, "2 requests were waiting for an answer, the limit");
    assert.equal(arrived(), 2);
    assert.deepEqual(samples.map((s) => s.status), [202, 202]);
  });
});

test("with the real fetch: a redirect is not followed, so no request and no body reaches another host", async () => {
  // Two servers on this machine. The first answers every request 307 or
  // 308 to the second, which would be sent the same method and body.
  const reached = [];
  const other = http.createServer((request, response) => {
    reached.push(`${request.method} ${request.url}`);
    request.resume();
    response.writeHead(202, { "content-type": "application/json" }).end("{}");
  });
  await new Promise((resolve) => other.listen(0, "127.0.0.1", resolve));
  let asked = 0;
  const first = http.createServer((request, response) => {
    request.resume();
    response
      .writeHead(asked++ % 2 ? 308 : 307, {
        location: `http://localhost:${other.address().port}${request.url}`,
      })
      .end();
  });
  await new Promise((resolve) => first.listen(0, "127.0.0.1", resolve));
  try {
    const { report, samples } = await run({
      network,
      tag: "abc123",
      rate: 20,
      // The request as the runner made it, sent to the first server.
      testTransport: (url, init) =>
        fetch(`http://127.0.0.1:${first.address().port}${new URL(url).pathname}`, init),
    });
    assert.equal(asked, 3);
    assert.deepEqual(reached, []);
    assert.equal(report.abort, "3 requests with no answer");
    assert.deepEqual(
      samples.map((s) => [s.status, s.outcome, s.detail]),
      [1, 2, 3].map(() => [undefined, "timeout", "no connection"])
    );
  } finally {
    for (const server of [first, other]) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test("a run with no test transport goes to development only, and nothing is sent to any other network", async () => {
  const real = globalThis.fetch;
  let sent = 0;
  const redirects = new Set();
  globalThis.fetch = async (url, init) => {
    sent++;
    redirects.add(init.redirect);
    throw new TypeError("no request leaves a test");
  };
  try {
    for (const other of ["blossm.network", "production.blossm.network", "development.blossm.network.example.com", network])
      await assert.rejects(
        run({ network: other, tag: "abc123" }),
        /^Error: A run is only sent to development\.blossm\.network$/
      );
    assert.equal(sent, 0);
    // With none named it is development: the first three requests go there,
    // get no answer here, and the run stops.
    const { report, samples } = await run({ tag: "abc123", rate: 20 });
    assert.equal(report.target, DEVELOPMENT);
    assert.equal(sent, 3);
    assert.ok(samples.every((s) => s.route == "POST c.session.core/start"));
    // And each is sent so that a redirect is an error, not followed.
    assert.deepEqual([...redirects], ["error"]);
  } finally {
    globalThis.fetch = real;
  }
});

const cli = (...args) =>
  spawnSync(process.execPath, [fileURLToPath(new URL("../stress/canary.mjs", import.meta.url)), ...args], {
    encoding: "utf8",
  });

test("the command takes no other network: it has no flag for one, and a run is confirmed by naming development", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "canary-cli-"));
  for (const args of [
    ["--network", "production.blossm.network", "--confirm", "production.blossm.network", "--out", out],
    ["--confirm", "production.blossm.network", "--out", out],
    ["--confirm", DEVELOPMENT],
    ["--out", out],
    ["--confirm", DEVELOPMENT, "--out", out, "--rate", "21"],
    ["--confirm", DEVELOPMENT, "--out", out, "--total", "5001"],
    ["--confirm", DEVELOPMENT, "--out", out, "--in-flight", "51"],
    ["--confirm", DEVELOPMENT, "--out", out, "--inflight", "5"],
  ]) {
    const { status, stdout } = cli(...args);
    assert.equal(status, 2, args.join(" "));
    assert.ok(!stdout.includes("Written to"));
  }
  assert.deepEqual(fs.readdirSync(out), []);
  const dry = cli("--dry");
  assert.equal(dry.status, 0);
  assert.match(dry.stdout, /^233 requests offered at 1 a second, over 233 seconds\. At most 10 waiting at once\.\n167 more kept for reading again and cleaning up: 400 requests at most\./);
});

test("the command attaches the owner's evidence to a written report and exits by the verdict", async () => {
  const { report } = await canary();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "canary-attach-"));
  const file = (name, value) => {
    fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
    return path.join(dir, name);
  };
  const fresh = () => file("report.json", { ...report, commit: "abcdef", dirty: false });
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, "report.json"), "utf8"));

  fresh();
  const bad = cli("--attach", file("bad.json", { window: {} }), "--report", dir);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^The evidence is not usable/);
  assert.equal(read().incomplete, true);

  const backlog = cli("--attach", file("backlog.json", evidenceFor(report, { backlog: 4 })), "--report", dir);
  assert.equal(backlog.status, 1);
  assert.deepEqual([read().passed, read().incomplete], [false, false]);

  fresh();
  const clean = cli("--attach", file("clean.json", evidenceFor(report)), "--report", dir);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout, "abc123: passed\n");
  assert.deepEqual([read().passed, read().incomplete], [true, false]);
  assert.match(fs.readFileSync(path.join(dir, "report.md"), "utf8"), /^# Stress canary abc123: passed\n/);
});
