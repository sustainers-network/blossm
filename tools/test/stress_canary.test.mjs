// The canary runner of tools/stress/canary.mjs, run whole against a network
// that is made up here: a small model of the routes the canary uses, which
// answers as docs/CORE_AUTH_BEHAVIOUR.md says the deployed ones do, and a
// clock the test moves. Each test bends one answer and reads the report.
//
// The journeys, the actor and its cookies, and the runner are the real ones.
// The network is not: nothing here says a deployed service answers so.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";

import {
  ALLOWED,
  HARD,
  JOURNEYS,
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
// `latency` is how long an answer takes and `lag` how long a view takes to
// show a write, both on the test's clock.
const fake = ({ time, bend = {}, latency = () => 100, lag = 0 } = {}) => {
  const sessions = new Map();
  const accounts = new Map();
  const nodes = new Map();
  const scenes = new Map();
  const groups = new Map();
  const seen = { requests: [], passwords: new Set(), tokens: new Set() };

  const cookieFor = (session) => {
    const context = {
      network,
      session: { root: session.root },
      ...(session.principal && { principal: { root: session.principal } }),
      ...(session.account && { account: { root: session.account } }),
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
        const made = { root: randomUUID(), at: time.now(), device: payload.device };
        sessions.set(made.root, made);
        const { context, cookies } = cookieFor(made);
        return reply(202, { context, receipt: { session: { root: made.root } } }, cookies);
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
          { context, receipt: { account: { root: account.root }, principal: { root: account.principal } } },
          cookies
        );
      }
      case "POST c.session.core/save": {
        seen.passwords.add(payload.password);
        const account = accounts.get(payload.username);
        if (account?.password != payload.password) return refused(400, "credentials");
        Object.assign(session, { account: account.root, principal: account.principal });
        const { context, cookies } = cookieFor(session);
        return reply(202, { context, receipt: { account: { root: account.root } } }, cookies);
      }
      case "POST c.node.system/register": {
        const key = `${session.root} ${headers.idempotency}`;
        const first = !nodes.has(key);
        if (first) {
          const made = Object.fromEntries(
            ["node", "scene", "group"].map((part) => [part, { root: randomUUID() }])
          );
          if (!mine) {
            session.principal = randomUUID();
            made.principal = { root: session.principal };
          }
          nodes.set(key, made);
          groups.set(made.group.root, { admins: [session.principal], members: [session.principal] });
          scenes.set(made.scene.root, { group: made.group.root, at: time.now() });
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
            ? [{ id: "AccountAdmin", subject: { root: session.account } }]
            : []),
          ...[...groups]
            .filter(([, group]) => group.admins.includes(mine))
            .map(([id]) => ({ id: "GroupAdmin", subject: { root: id } })),
        ]);
      case "GET f/public-key":
        return new URL(url).searchParams.get("version") == "3"
          ? reply(200, { key: "some-public-key" })
          : reply(404, {});
      case "GET v.session/sessions":
        return reply(200, {
          content:
            time.now() - session.at >= lag
              ? [{ headers: { id: session.root }, body: { device: session.device } }]
              : [],
        });
      case "GET v/scenes": {
        // A view shows what was so `lag` ago: a write since is not in it.
        const settled = ({ at }) => !at || time.now() - at >= lag;
        return reply(200, {
          content: [...scenes]
            .filter(([, scene]) => {
              const group = groups.get(scene.group);
              const member = group.members.includes(mine);
              return (
                (settled(scene) ? !scene.deleted : scene.deleted) &&
                (settled(group) ? member : !member || group.admins.includes(mine))
              );
            })
            .map(([id]) => ({ headers: { id }, body: {} })),
        });
      }
    }
  };

  const fetchFn = async (url, init) => {
    const name = `${init.method} ${new URL(url).hostname.slice(0, -network.length - 1)}${new URL(url).pathname}`;
    const sent = init.body ? JSON.parse(init.body) : {};
    const token = /access=([^;]+)/.exec(init.headers.cookie || "")?.[1];
    const session =
      token &&
      sessions.get(JSON.parse(Buffer.from(token.split(".")[1], "base64url")).context.session.root);
    const asked = { name, at: time.now(), payload: sent.payload, session };
    seen.requests.push(asked);
    await time.sleep(latency(asked));
    let given = answer(name, sent, session, url);
    if (bend[name]) given = bend[name](given, asked) || given;
    return {
      status: given.status,
      headers: { getSetCookie: () => given.cookies || [] },
      text: async () => (given.body === undefined ? "" : JSON.stringify(given.body)),
    };
  };
  return { fetchFn, seen, sessions, scenes, accounts };
};

// A whole run on the test's clock.
const canary = async (options = {}, asked = {}) => {
  const time = clock();
  const net = fake({ time, ...options });
  const { report, samples } = await time.drive(
    run({ network, tag: "abc123", fetchFn: net.fetchFn, now: time.now, sleep: time.sleep, ...asked })
  );
  return { report, samples, net };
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

test("a ceiling is refused whatever is asked, and a run over 60 minutes too", async () => {
  assert.deepEqual(caps(), { total: 300, rate: 1, inFlight: 10 });
  assert.deepEqual(caps({ total: HARD.total, rate: HARD.rate, inFlight: HARD.inFlight }), {
    total: 5000,
    rate: 20,
    inFlight: 50,
  });
  assert.throws(() => caps({ total: 5001, rate: 20 }), /--total 5001 is over the ceiling of 5000/);
  assert.throws(() => caps({ rate: 20.5 }), /--rate 20.5 is over the ceiling of 20/);
  assert.throws(() => caps({ inFlight: 51 }), /--in-flight 51 is over the ceiling of 50/);
  assert.throws(() => caps({ total: 5000, rate: 1 }), /over 60 minutes/);
  for (const bad of [{ total: 0 }, { rate: -1 }, { rate: NaN }, { total: 10.5 }, { inFlight: Infinity }])
    assert.throws(() => caps(bad));
  assert.throws(() => plan({ rate: 21 }), /ceiling/);
  // The run itself refuses, before anything is sent.
  let sent = 0;
  await assert.rejects(
    run({ network, tag: "abc123", rate: 21, fetchFn: () => sent++ }),
    /ceiling/
  );
  assert.equal(sent, 0);
});

test("the plan is a timetable: one offer every 1/rate seconds, within the total, in the mix's shares", () => {
  const planned = plan();
  assert.equal(planned.turns.length, 260);
  assert.ok(planned.turns.length + planned.reserve <= planned.total);
  const count = (name) => planned.instances.filter((i) => i.journey == name).length;
  assert.deepEqual(
    Object.keys(JOURNEYS).map((name) => [name, count(name)]),
    [["prepare", 3], ["wrong", 3], ["lifecycle", 12], ["signin", 9], ["reads", 7], ["churn", 5], ["node", 2]]
  );
  // Every step of every journey has a turn.
  assert.equal(
    planned.turns.length,
    planned.instances.reduce((sum, i) => sum + JOURNEYS[i.journey].length, 0)
  );
  // The accounts are registered before anything signs in to one.
  assert.ok(planned.turns.slice(0, 15).every((i) => i.journey == "prepare"));

  // At four a second the offers are a quarter of a second apart.
  const fast = plan({ total: 400, rate: 4 });
  const lines = describe(fast).split("\n");
  assert.match(lines[0], new RegExp(`^${fast.turns.length} requests offered at 4 a second`));
  assert.deepEqual(
    lines.slice(-fast.turns.length, -fast.turns.length + 3).map((line) => line.trim().split("s ")[0]),
    ["0.0", "0.3", "0.5"]
  );

  // No more than 20 nodes, however long the run.
  const long = plan({ total: 5000, rate: 2 });
  const nodes = long.instances.reduce(
    (sum, i) => sum + ({ churn: 2, node: 1 }[i.journey] || 0),
    0
  );
  assert.equal(nodes, 20);
  assert.ok(long.turns.length + long.reserve <= 5000);
});

test("only requests on the list are sent: one that sends mail or a text is refused", () => {
  const post = (payload) => ({ method: "POST", body: JSON.stringify({ payload }) });
  const at = (host, path) => `https://${host}.${network}/${path}`;
  assert.equal(
    route(network, at("c.session.core", "save"), post({ username: "u", password: "p" })),
    "POST c.session.core/save"
  );
  for (const [host, path, payload] of [
    ["c.session.core", "save", { email: "someone@example.com" }],
    ["c.session.core", "save", { username: "u", password: "p", email: "someone@example.com" }],
    ["c.account.core", "add-email", { email: "someone@example.com" }],
    ["c.account.core", "recover-password", { username: "u", newPassword: "p" }],
    ["c.account.core", "enable-email-factor", {}],
    ["c.challenge.core", "issue", {}],
    ["c.sms.comms", "send", { to: "+10000000000" }],
    ["c.email.comms", "send-auth-code", {}],
  ])
    assert.throws(
      () => route(network, at(host, path), post(payload)),
      (error) => error.kind == "refused" && !/@|\+1/.test(error.message),
      `${host}/${path}`
    );
  // Another network's host, whatever the route.
  assert.throws(() =>
    route(network, "https://c.session.core.other.network/start", post({ device: {} }))
  );
  assert.ok(!Object.keys(ALLOWED).some((name) => /email|sms|comms|challenge|recover/.test(name)));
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
    assert.equal(report.passed, false);
    assert.equal(liveSessions(net), 0);
  } finally {
    JOURNEYS.lifecycle[1] = [name, real];
  }
});

test("a clean run passes every gate, is sent on time, and leaves no session or scene behind", async () => {
  const { report, samples, net } = await canary();
  assert.deepEqual(failing(report), []);
  assert.equal(report.passed, true);
  assert.equal(report.abort, null);
  assert.equal(report.achieved.requests, 260);
  assert.equal(report.requests.total, 260);
  assert.ok(Math.abs(report.achieved.perSecond - 1) < 0.01);
  // Refused as they should be: 12 old tokens, 7 with no principal, 7 with
  // no token, 5 guests, 3 wrong passwords.
  assert.deepEqual(report.requests.byStatus, { "2xx": 226, "4xx": 34 });
  assert.equal(report.convergence.readAgain, 0);
  assert.deepEqual(report.cleanup, { scenes: 0, sessions: 0, left: [], unanswered: 0 });
  assert.deepEqual(
    { accounts: report.residue.accounts, sessions: report.residue.sessions, nodes: report.residue.nodes },
    { accounts: 3, sessions: 46, nodes: 12 }
  );
  assert.equal(net.sessions.size, 46);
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
  assert.equal(report.steps["lifecycle: start"].latency.count, 12);
  assert.equal(report.steps["lifecycle: start"].latency.p99, 100);
  assert.match(markdown({ ...report, commit: "abcdef" }), /^# Stress canary abc123: passed/);
});

test("offers leave on time when answers are slow, and latency is counted from when a request was due", async () => {
  // Every answer takes 2.5 seconds, and the first takes 4: longer than the
  // 3 seconds to its journey's next turn.
  let first = true;
  const { report, samples, net } = await canary({
    latency: () => (first ? ((first = false), 4000) : 2500),
  });
  assert.equal(report.passed, true);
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
  assert.equal(report.steps["prepare: register"].latency.max, 3500);
  assert.equal(report.steps["prepare: register"].service.max, 2500);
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
});

test("an accepted write that never shows is a lost operation, once its 30 seconds are up", async () => {
  // The first session to read its view is never in it.
  let hidden;
  const { report, samples } = await canary({
    bend: {
      "GET v.session/sessions": (given, { session }) =>
        (hidden ||= session) == session ? { status: 200, body: { content: [] } } : given,
    },
  });
  assert.deepEqual(failing(report), ["lost accepted operations", "ran to its end"]);
  assert.equal(gate(report, "lost accepted operations").count, 1);
  const reads = samples.filter(
    (s) => s.journey == "lifecycle" && s.instance == 0 && s.step == "sessions view"
  );
  assert.deepEqual(new Set(reads.slice(0, -1).map((s) => s.outcome)), new Set(["pending"]));
  assert.equal(reads.at(-1).outcome, "lost");
  assert.ok(reads.at(-1).planned - reads[0].planned >= 30000);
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
        other.receipt.node.root = "another-node";
        return session.asked == 2 ? { ...given, body: other } : given;
      },
    },
  });
  assert.deepEqual(failing(report), ["duplicate logical effects", "ran to its end"]);
  assert.equal(gate(report, "duplicate logical effects").count, 2);
  // What the broken journeys made is cleaned up all the same.
  assert.equal(report.cleanup.scenes, 2);
  assert.equal(scenesLeft(net), 0);
  assert.equal(liveSessions(net), 0);
});

test("an ended session's token that still works, and a wrong password that signs in, are unauthorized successes", async () => {
  const { report } = await canary({
    bend: {
      "GET f.session.core/terminated": (given) =>
        given.status == 401 ? { status: 200, body: false } : given,
      "POST c.session.core/save": (given) =>
        given.status == 400 ? { status: 202, body: { receipt: {}, context: {} } } : given,
    },
  });
  assert.deepEqual(failing(report), ["unauthorized successes", "ran to its end"]);
  // 12 old tokens, 7 requests with no token, 3 wrong passwords.
  assert.equal(gate(report, "unauthorized successes").count, 22);
});

test("a request that is never answered fails its gate", async () => {
  const { report } = await canary({
    bend: {
      "POST c.session.core/terminate": nth(4, () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }),
    },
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
  assert.equal(report.passed, false);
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
  assert.equal(report.passed, false);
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
  assert.ok(report.achieved.offers < 10);
  assert.equal(liveSessions(net), 0);
});

test("views that show a write late are read again, and the run still passes", async () => {
  const { report, samples, net } = await canary({ lag: 12000 });
  assert.deepEqual(failing(report), []);
  assert.ok(report.convergence.readAgain > 0);
  // The steps pushed past a journey's turns are finished after the load.
  assert.ok(samples.some((s) => s.phase == "converge"));
  assert.ok(report.requests.total <= 300);
  assert.equal(liveSessions(net), 0);
  assert.equal(scenesLeft(net), 0);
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
  assert.equal(report.passed, false);
  assert.ok(net.seen.passwords.size >= 6 && net.seen.tokens.size > 40);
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
