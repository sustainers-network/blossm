import assert from "node:assert/strict";
import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";
import rerun from "@blossm/command-event/rerun.js";
import { compare, hash } from "@blossm/crypt";
import { fake, replace, restore, useFakeTimers } from "sinon";

import main from "../../main.js";
import normalize from "../../normalize.js";
import deps from "../../deps.js";

// What the challenge store does with the events this command writes. The
// build of a procedure holds only that procedure's files, so the store's own
// handlers can't be imported here.
const merge = (state, payload) => ({ ...state, ...payload });
const handlers = {
  // eslint-disable-next-line no-unused-vars
  authenticate: ({ source, outcome, session, principal, account, events, required, factorAccount, ...state }, payload) => ({
    ...state,
    ...payload,
  }),
  complete: merge,
  pickup: (state) => ({
    ...state,
    pickupAttempts: (state.pickupAttempts || 0) + 1,
  }),
  request: (state, payload) => ({
    ...state,
    requests: [...(state.requests || []), payload.requested].slice(-20),
    requestIds: [...(state.requestIds || []), payload.requestId].slice(-20),
  }),
  "release-request": (state, payload) => {
    const kept = (_, index) => state.requestIds[index] != payload.requestId;
    return {
      ...state,
      requests: state.requests.filter(kept),
      requestIds: state.requestIds.filter(kept),
    };
  },
  // The account store's.
  "register-username": merge,
};

const rule = "authenticate.challenge.core";
const now = Date.parse("2026-10-23T12:00:00.000Z");
const username = "some_user-1";
const password = "some-password";
const payload = { username, password };
// Worked out from the username and from the session, the same every time.
const accountRoot = "f5e0a36b-8f13-4de5-b6e8-764ba8af93c5";
const network = "some.network";
const session = { root: "session-root", service: "core", network };
const context = { session, network };
const account = { root: accountRoot, service: "core", network };
const principal = { root: "account-principal", service: "core", network };
const claims = { iss: "some-iss", aud: "some-aud", exp: "2027-01-01T00:00:00.000Z" };
const steps = ["session-upgrade", "complete"];
// The challenge `challenge.issue-factor` answers with.
const factorChallenge = { root: "factor-challenge-root", service: "core", network };

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const stale = () =>
  Object.assign(new Error("Event number incorrect."), { statusCode: 412 });

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

// Stores that number each root's events and keep a step once, the session
// commands and `account.register` as seams, and the order things happen in.
// The command runtime and the event runner are real. `fail` names what fails
// while it is set. The account is there, finished, unless `registered` says
// otherwise, and asks for a second proof when `factor` says so.
// A caller's name as a gateway makes one: 64 lowercase hex characters.
const caller = (number) => String(number).padStart(64, "0");

const fixture = ({ registered = "finished", push, factor } = {}) => {
  const stores = new Map();
  const kept = new Map();
  const upgrades = new Map();
  const order = [];
  const signed = [];
  const finished = [];
  const factors = [];
  const fail = {};
  let pushed;
  let ids = 0;

  const events = (store) =>
    stores.get(store) || stores.set(store, []).get(store);

  // One transaction: every number is checked before anything is added.
  const write = (store, eventData) => {
    const counts = {};
    const count = (root) =>
      (counts[root] ??= events(store).filter((e) => e.headers.root == root).length);
    const stored = eventData.map(({ event, number }) => {
      const allotted = count(event.headers.root);
      if (number != undefined && number != allotted) throw stale();
      counts[event.headers.root]++;
      return {
        ...event,
        hash: `${store} ${event.headers.root} ${allotted}`,
        headers: { ...event.headers, number: allotted },
      };
    });
    events(store).push(...stored);
    return stored;
  };

  const finish = () =>
    write("core.account", [
      {
        event: {
          headers: { root: accountRoot, action: "complete" },
          payload: { source: "some-hash", outcome: "registered" },
        },
      },
    ]);
  if (registered)
    write("core.account", [
      {
        event: {
          headers: { root: accountRoot, action: "register-username" },
          payload: { username, password: "hashed-password", account, principal },
        },
      },
    ]);
  if (registered == "finished") finish();
  if (factor)
    write("core.account", [
      {
        event: {
          headers: { root: accountRoot, action: "enable-two-factor" },
          payload: {
            twoFactor: { method: factor == "app" ? "app" : "email", enabled: true },
          },
        },
      },
    ]);

  const none = () => () => undefined;
  const options = {
    mainFn: main,
    normalizeFn: normalize,
    rules: [
      { id: rule, action: "authenticate", domain: "challenge", service: "core" },
    ],
    readStepFn: async ({ operation, step }) => kept.get(`${operation} ${step}`) || [],
    commitStepFn: async ({ domain, service, operation, step, eventData }) => {
      if (fail.step == step) throw fail.error;
      const id = `${operation} ${step}`;
      if (kept.has(id)) return { outcome: "duplicate", events: kept.get(id) };
      kept.set(id, write(`${service}.${domain}`, eventData));
      order.push(step);
      return { outcome: "committed", events: kept.get(id) };
    },
    aggregateFn:
      () =>
      async (root, { domain = "challenge", notFoundThrows = true } = {}) => {
        const written = events(`core.${domain}`).filter(
          (e) => e.headers.root == root
        );
        if (!written.length) {
          if (!notFoundThrows)
            return;
          throw Object.assign(new Error("Not found."), { statusCode: 404 });
        }
        return {
          lastEventNumber: written.length - 1,
          state: written.reduce(
            (state, e) => (handlers[e.headers.action] || merge)(state, e.payload),
            {}
          ),
        };
      },
    queryAggregatesFn: none,
    readFactFn: none,
    streamFactFn: none,
    countFn: none,
    // The two session commands, `account.register` and
    // `challenge.issue-factor`. The upgrade's store drops a second send with
    // the same idempotency value, which a step always sends.
    commandFn: (set) => async (command) => {
      if (command.name == "issue-factor") {
        assert.equal(command.domain, "challenge");
        if (fail.step == "issue-factor") throw fail.error;
        factors.push(command.options);
        order.push("issue-factor");
        return {
          body: {
            receipt: { challenge: factorChallenge },
            required: { method: "email" },
            _tokens: [{ type: "challenge", value: `factor-token-${factors.length}` }],
          },
        };
      }
      if (command.name == "register") {
        assert.equal(command.domain, "account");
        if (fail.step == "finish") throw fail.error;
        finished.push(command);
        order.push("finish");
        finish();
        return {};
      }
      assert.equal(command.domain, "session");
      if (command.name == "upgrade") {
        if (fail.step == "session-upgrade") throw fail.error;
        if (!upgrades.has(set.idempotency)) {
          upgrades.set(set.idempotency, command.payload);
          order.push("session-upgrade");
        }
        return { body: { context: { ...set.context, ...command.payload } } };
      }
      assert.equal(command.name, "access");
      if (fail.step == "access") throw fail.error;
      order.push("access");
      signed.push({
        context: command.context,
        claims: command.claims ?? set.claims,
      });
      return {
        body: {
          context: command.context,
          _tokens: [{ type: "access", value: `signed-token-${signed.length}` }],
        },
      };
    },
    // The challenge's own store, written directly by a request.
    addFn: async ({ domain, service, eventData }) => {
      const action = eventData[0].event.headers.action;
      if (fail.step == action) throw fail.error;
      // As the store does when a write waits its turn.
      await Promise.resolve();
      const stored = write(`${service}.${domain}`, eventData);
      // The counts are not part of the order of the work: a try counted and
      // a try taken back are looked at on their own.
      if (!["request", "release-request"].includes(action)) order.push(action);
      // The store publishes a saved proof, and its notice reaches the command
      // while the request is still at work.
      if (push && action == "authenticate")
        pushed = runEvent({ rule, event: stored[0] });
      return { body: { outcomes: stored.map(() => "committed"), events: stored } };
    },
    eventFn: async ({ root, number }) =>
      events("core.challenge").find(
        (e) => e.headers.root == root && e.headers.number == number
      ),
  };
  const runEvent = run(options);
  const request = async (sent = payload, { callerHmac, from = context, events } = {}) => {
    const reply = {};
    const res = {
      set: () => res,
      status: (status) => ((reply.status = status), res),
      send: (body) => {
        order.push("answered");
        reply.body = body;
      },
      sendStatus: (status) => (reply.status = status),
    };
    await commandPost({
      ...options,
      runEventFn: runEvent,
      generateRootFn: () => `some-id-${++ids}`,
    })(
      {
        body: {
          payload: { ...sent },
          context: from,
          claims,
          // What `session.save` passes beside the payload.
          ...(events && { options: { events } }),
          headers: {},
          // The caller's address, as a gateway passes it on.
          ...(callerHmac && { tx: { callerHmac } }),
        },
      },
      res
    );
    return reply;
  };
  const of = (action) =>
    events("core.challenge").filter((e) => e.headers.action == action);
  const counts = async () =>
    Object.fromEntries([
      ...[...stores].map(([store, written]) => [store, written.length]),
      ["upgrades", upgrades.size],
    ]);
  // Everything this command wrote anywhere, as text: the account's store
  // was written by the fixture.
  const stored = () =>
    JSON.stringify([
      [...stores].filter(([store]) => store != "core.account"),
      [...kept],
      [...upgrades],
    ]);
  return {
    request,
    runEvent,
    options,
    order,
    signed,
    finished,
    factors,
    fail,
    events,
    kept,
    upgrades,
    of,
    proof: () => of("authenticate")[0],
    counts,
    stored,
    pushed: () => pushed,
  };
};

describe("Password sign-in through the command runtime", () => {
  let clock;
  let environment;
  beforeEach(() => {
    environment = { ...process.env };
    Object.assign(process.env, {
      DOMAIN: "challenge",
      SERVICE: "core",
      NETWORK: network,
      PROCEDURE: "command",
      NAME: "password",
      OPERATION_HASH: "password-operation",
    });
    clock = useFakeTimers({ now, toFake: ["Date"] });
    replace(
      deps,
      "compare",
      fake(async (sent, stored) => sent == password && stored == "hashed-password")
    );
  });
  afterEach(() => {
    restore();
    clock.restore();
    for (const key of Object.keys(process.env))
      if (!(key in environment)) delete process.env[key];
    Object.assign(process.env, environment);
  });

  it("counts the try, compares, writes the proof, then the upgrade and the completion, and only then signs and answers", async () => {
    const f = fixture();

    const reply = await f.request();

    assert.deepEqual(f.order, ["authenticate", ...steps, "access", "answered"]);
    assert.equal(reply.status, 202);
    assert.deepEqual(reply.body, {
      receipt: { account },
      context: { ...context, account, principal },
      _tokens: [{ type: "access", value: "signed-token-1" }],
      _revoke: undefined,
    });
    // The proof, on a root of its own worked out from the session.
    const proof = f.proof();
    assert.match(proof.headers.root, uuid);
    assert.notEqual(proof.headers.root, accountRoot);
    assert.equal(proof.headers.number, 0);
    assert.deepEqual(proof.payload, {
      authenticated: new Date(now).toISOString(),
      authenticationNumber: 0,
      method: "password",
      upgrade: { account, principal },
      claims,
    });
    assert.deepEqual([...f.upgrades.values()], [{ account, principal }]);
    const [complete] = f.kept.get(`${proof.hash} complete`);
    assert.deepEqual(complete.payload, {
      source: proof.hash,
      outcome: "completed",
      session,
      account,
      principal,
    });
    // Signed for the session as upgraded, with the caller's own claims.
    assert.deepEqual(f.signed, [
      { context: { ...context, account, principal }, claims },
    ]);
    // Neither the password nor the username is stored anywhere.
    assert(!f.stored().includes(password));
    assert(!f.stored().includes(username));
    assert.deepEqual(f.finished, []);
  });

  it("lowercases the username before it looks for the account", async () => {
    const f = fixture();

    const reply = await f.request({ username: "Some_USER-1", password });

    assert.equal(reply.status, 202);
  });

  describe("a try that is refused", () => {
    it("answers an unknown username and a wrong password alike, after one comparison each", async () => {
      const cases = [
        // Nobody has this username: compared with a hash of nothing.
        { sent: { username: "nobody-here", password }, f: fixture() },
        { sent: { username, password: "some-wrong-password" }, f: fixture() },
      ];
      const errors = [];
      for (const { sent, f } of cases) {
        deps.compare.resetHistory();
        const error = await thrownBy(() => f.request(sent));
        errors.push(error);

        assert.equal(deps.compare.callCount, 1);
        // Counted before it was compared: once for the caller, once in all.
        assert.deepEqual(
          f.of("request").map((e) => Object.keys(e.payload)),
          [
            ["requested", "requestId"],
            ["requested", "requestId"],
          ]
        );
        assert.deepEqual(f.order, []);
        assert(!f.stored().includes(sent.password));
        assert(!JSON.stringify(error.toJSON()).includes(sent.password));
        assert(!JSON.stringify(error.toJSON()).includes(sent.username));
      }
      for (const error of errors) {
        assert.equal(error.statusCode, 400);
        assert.deepEqual(error.toJSON(), errors[0].toJSON());
        assert.deepEqual(error.toJSON().info, { reason: "credentials" });
      }
    });

    it("compares an unknown username's password with a hash made as an account's is, which no password matches", async () => {
      restore();
      clock = useFakeTimers({ now, toFake: ["Date"] });
      const seen = [];
      replace(
        deps,
        "compare",
        fake(async (sent, stored) => (seen.push(stored), compare(sent, stored)))
      );
      const f = fixture({ registered: false });

      const error = await thrownBy(() => f.request());

      assert.equal(error.toJSON().info.reason, "credentials");
      const [dummy] = seen;
      // The same kind and cost as a real hash, so the comparison is the same work.
      assert.equal(dummy.slice(0, 7), (await hash("anything")).slice(0, 7));
      assert.equal(dummy.length, 60);
      assert.equal(await compare("", dummy), false);
    });

    it("refuses a password over 72 bytes that bcrypt would take for the right one, as any wrong password, after comparing it", async () => {
      // bcrypt reads the first 72 bytes only.
      const cut = (text) => Buffer.from(text).subarray(0, 72).toString();
      const long = "a".repeat(72);
      deps.compare = fake(
        async (sent, stored) => cut(sent) == long && stored == "hashed-password"
      );
      const f = fixture();
      const wrong = await thrownBy(() =>
        f.request({ username, password: "some-wrong-password" })
      );

      for (const suffix of ["b", "é"]) {
        deps.compare.resetHistory();
        const error = await thrownBy(() =>
          f.request({ username, password: long + suffix })
        );
        assert.deepEqual(error.toJSON(), wrong.toJSON());
        assert.equal(deps.compare.callCount, 1);
      }
      assert.deepEqual(f.order, []);

      // The password itself signs in, and a longer one does not pick that up.
      assert.equal((await f.request({ username, password: long })).status, 202);
      const error = await thrownBy(() =>
        f.request({ username, password: long + "b" })
      );
      assert.deepEqual(error.toJSON(), wrong.toJSON());
      assert.equal(f.signed.length, 1);
    });

    it("lets one caller try five wrong passwords for a username in 15 minutes, and compares nothing for the sixth", async () => {
      const f = fixture();
      const wrong = { username, password: "some-wrong-password" };
      for (let i = 0; i < 5; i++) {
        const error = await thrownBy(() => f.request(wrong, { callerHmac: caller(7) }));
        assert.equal(error.toJSON().info.reason, "credentials");
      }
      deps.compare.resetHistory();
      const before = await f.counts();

      // The right password is refused too.
      const error = await thrownBy(() => f.request(payload, { callerHmac: caller(7) }));

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.toJSON().info, { reason: "requests" });
      assert.equal(deps.compare.callCount, 0);
      assert.deepEqual(await f.counts(), before);

      // Another username from that caller, and that username from another
      // caller, are each still compared.
      await thrownBy(() =>
        f.request({ username: "nobody-here", password }, { callerHmac: caller(7) })
      );
      const reply = await f.request(payload, { callerHmac: caller(8) });
      assert.equal(deps.compare.callCount, 2);
      assert.equal(reply.status, 202);
    });

    it("counts again once the window has passed", async () => {
      const f = fixture();
      for (let i = 0; i < 5; i++)
        await thrownBy(() => f.request({ username, password: "wrong" }));
      assert.equal(
        (await thrownBy(() => f.request())).toJSON().info.reason,
        "requests"
      );

      clock.tick(15 * 60 * 1000);

      assert.equal((await f.request()).status, 202);
    });

    it("counts each caller on its own, and tries with no caller named together", async () => {
      const f = fixture();
      const wrong = { username, password: "wrong" };
      for (const callerHmac of [caller(7), caller(7), caller(7), caller(8), undefined, undefined])
        await thrownBy(() => f.request(wrong, { callerHmac }));

      const roots = f.of("request").map((e) => e.headers.root);
      // Counts of three, one and two, and the count of everyone's tries, six.
      const perRoot = Object.values(Object.groupBy(roots, (root) => root))
        .map((of) => of.length)
        .sort();
      assert.deepEqual(perRoot, [1, 2, 3, 6]);
    });

    it("counts everyone's tries at a username together and refuses nobody for them", async () => {
      const f = fixture();
      for (let i = 0; i < 25; i++) {
        const error = await thrownBy(() =>
          f.request({ username, password: "wrong" }, { callerHmac: caller(i) })
        );
        assert.equal(error.toJSON().info.reason, "credentials");
      }

      const roots = f.of("request").map((e) => e.headers.root);
      const total = roots.filter(
        (root) => roots.filter((other) => other == root).length == 25
      );
      assert.equal(total.length, 25);
      // The owner still signs in.
      assert.equal((await f.request(payload, { callerHmac: caller(99) })).status, 202);
    });

    it("counts a try again when another took its number, until it is written or the limit is reached", async () => {
      const f = fixture();
      const wrong = { username, password: "wrong" };

      // Six at one moment from one address: each reads no count.
      const results = await Promise.all(
        Array.from({ length: 6 }, () => thrownBy(() => f.request(wrong)))
      );

      const reasons = results.map((error) => error.toJSON().info.reason).sort();
      assert.deepEqual(reasons, [
        ...Array(5).fill("credentials"),
        "requests",
      ]);
      assert.equal(deps.compare.callCount, 5);
    });

    it("compares nothing when the count can't be written", async () => {
      const f = fixture();
      f.fail.step = "request";
      f.fail.error = new Error("the store was not reached");

      assert.equal(await thrownBy(f.request), f.fail.error);
      assert.equal(deps.compare.callCount, 0);
    });
  });

  describe("a password found right", () => {
    // The caller's count as the store holds it: the root is the one a try
    // was taken back from, or else the first a try was counted on.
    const count = (f) =>
      f.options.aggregateFn()(
        (f.of("release-request")[0] ?? f.of("request")[0]).headers.root
      );
    // A session of its own for each sign-in: a session proves one password.
    const from = (number) => ({
      ...context,
      session: { ...session, root: `session-root-${number}` },
    });
    const callerHmac = caller(7);

    it("is taken back from the caller's count by its own id, numbered just after its try and before the proof, and left in everyone's", async () => {
      const f = fixture();

      assert.equal((await f.request(payload, { callerHmac })).status, 202);

      const [mine, everyone] = f.of("request");
      const [release] = f.of("release-request");
      assert.equal(f.of("release-request").length, 1);
      assert.equal(release.headers.root, mine.headers.root);
      assert.equal(release.headers.number, mine.headers.number + 1);
      assert.deepEqual(release.payload, { requestId: mine.payload.requestId });
      assert.notEqual(everyone.headers.root, mine.headers.root);
      const written = f.events("core.challenge");
      assert(written.indexOf(release) < written.indexOf(f.proof()));
      assert.deepEqual((await count(f)).state, { requests: [], requestIds: [] });
      assert.equal(
        (await f.options.aggregateFn()(everyone.headers.root)).state.requests
          .length,
        1
      );
    });

    it("signs in six times in a row from one address, each from a session of its own", async () => {
      const f = fixture();

      for (let number = 1; number <= 6; number++)
        assert.equal(
          (await f.request(payload, { callerHmac, from: from(number) })).status,
          202
        );

      assert.equal(f.signed.length, 6);
      assert.equal(f.of("release-request").length, 6);
      assert.deepEqual((await count(f)).state.requests, []);
    });

    it("does not take a wrong try back: five wrong ones are refused a sixth however many right ones come between", async () => {
      const f = fixture();
      const wrong = { username, password: "some-wrong-password" };

      for (let number = 1; number <= 5; number++) {
        const error = await thrownBy(() => f.request(wrong, { callerHmac }));
        assert.equal(error.toJSON().info.reason, "credentials");
        if (number < 5)
          assert.equal(
            (await f.request(payload, { callerHmac, from: from(number) })).status,
            202
          );
      }

      assert.equal((await count(f)).state.requests.length, 5);
      deps.compare.resetHistory();
      const error = await thrownBy(() =>
        f.request(payload, { callerHmac, from: from(5) })
      );
      assert.deepEqual(error.toJSON().info, { reason: "requests" });
      assert.equal(deps.compare.callCount, 0);
    });

    it("takes back nothing for a wrong password, an unknown username or a password over 72 bytes", async () => {
      const long = "a".repeat(72);
      deps.compare = fake(
        async (sent, stored) => stored == "hashed-password" && sent.startsWith(long)
      );
      const f = fixture();

      for (const sent of [
        { username, password: "some-wrong-password" },
        { username: "nobody-here", password },
        { username, password: long + "b" },
      ])
        assert.equal(
          (await thrownBy(() => f.request(sent, { callerHmac }))).toJSON().info.reason,
          "credentials"
        );

      assert.deepEqual(f.of("release-request"), []);
    });

    for (const [name, error] of [
      ["its number is taken", stale()],
      [
        "the store does not answer",
        Object.assign(new Error("Unavailable."), { statusCode: 503 }),
      ],
    ])
      it(`signs in all the same when ${name} as the try is taken back, and the try stays counted`, async () => {
        const f = fixture();
        f.fail.step = "release-request";
        f.fail.error = error;

        const reply = await f.request(payload, { callerHmac });

        assert.equal(reply.status, 202);
        assert.equal(f.signed.length, 1);
        assert.deepEqual(f.of("release-request"), []);
        assert.equal((await count(f)).state.requests.length, 1);
      });

    it("is taken back again when it is found right on a pickup, and never by a notice's run", async () => {
      const f = fixture();
      await f.request(payload, { callerHmac });

      await f.runEvent({ rule, event: f.proof() });
      assert.equal(f.of("release-request").length, 1);

      assert.equal((await f.request(payload, { callerHmac })).status, 202);
      assert.equal(f.of("pickup").length, 1);
      assert.equal(f.of("release-request").length, 2);
      assert.deepEqual((await count(f)).state.requests, []);
    });

    it("is taken back when a second proof is still owed", async () => {
      const f = fixture({ factor: "email" });

      const reply = await f.request(payload, { callerHmac });

      assert.equal(reply.status, 202);
      assert.deepEqual(f.signed, []);
      assert.equal(f.of("release-request").length, 1);
      assert.deepEqual((await count(f)).state.requests, []);
    });

    it("keeps a count's write to a time and an id, and a take-back to an id", async () => {
      const f = fixture();
      await f.request(payload, { callerHmac });

      for (const { payload: counted } of f.of("request"))
        assert.deepEqual(Object.keys(counted), ["requested", "requestId"]);
      for (const { payload: released } of f.of("release-request"))
        assert.deepEqual(Object.keys(released), ["requestId"]);
      assert(!f.stored().includes(password));
      assert(!f.stored().includes(callerHmac));
    });
  });

  describe("an account whose setup stopped partway", () => {
    it("is finished by the command that owns it before the proof is written", async () => {
      const f = fixture({ registered: "unfinished" });

      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.deepEqual(f.order, [
        "finish",
        "authenticate",
        ...steps,
        "access",
        "answered",
      ]);
      const [{ name, domain, options }] = f.finished;
      assert.deepEqual({ name, domain, options }, {
        name: "register",
        domain: "account",
        options: { finish: true },
      });
    });

    it("is not asked about for a wrong password", async () => {
      const f = fixture({ registered: "unfinished" });

      await thrownBy(() => f.request({ username, password: "wrong" }));

      assert.deepEqual(f.finished, []);
    });

    it("is not signed in to while it can't be finished", async () => {
      const f = fixture({ registered: "unfinished" });
      f.fail.step = "finish";
      f.fail.error = Object.assign(new Error("unavailable"), { statusCode: 503 });

      assert.equal(await thrownBy(f.request), f.fail.error);
      assert.deepEqual(f.order, []);
      assert.equal(f.proof(), undefined);

      f.fail.step = undefined;
      assert.equal((await f.request()).status, 202);
    });
  });

  for (const step of ["authenticate", ...steps]) {
    it(`answers nothing when ${step} fails, and the same password then finishes the sign-in once`, async () => {
      const f = fixture();
      f.fail.step = step;
      f.fail.error = new Error("the store was not reached");

      assert.equal(await thrownBy(f.request), f.fail.error);
      assert.deepEqual(f.signed, []);
      assert(!f.order.includes("answered"));

      f.fail.step = undefined;
      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.equal(f.of("authenticate").length, 1);
      assert.equal(f.upgrades.size, 1);
      assert.equal(f.of("complete").length, 1);
      // A proof that was stored is picked up, at the cost of one pickup.
      assert.equal(f.of("pickup").length, step == "authenticate" ? 0 : 1);
    });
  }

  describe("a password found right, asked for again", () => {
    it("signs again for a caller whose answer was lost, and writes one pickup and nothing more", async () => {
      const f = fixture();
      await f.request();
      const before = await f.counts();

      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body.receipt, { account });
      assert.equal(reply.body._tokens[0].value, "signed-token-2");
      // The pickup, the two counts of the try, and the caller's taken back.
      assert.deepEqual(await f.counts(), {
        ...before,
        "core.challenge": before["core.challenge"] + 4,
      });
      const [pickup] = f.of("pickup");
      assert.deepEqual(Object.keys(pickup.payload), ["attemptId"]);
      assert.equal(pickup.headers.root, f.proof().headers.root);
      // Compared again.
      assert.equal(deps.compare.callCount, 2);
    });

    it("refuses a wrong password and another username as any wrong try, at the cost of a pickup each", async () => {
      const f = fixture();
      await f.request();

      const wrong = await thrownBy(() =>
        f.request({ username, password: "some-wrong-password" })
      );
      const unknown = await thrownBy(() =>
        f.request({ username: "nobody-here", password })
      );

      for (const error of [wrong, unknown]) {
        assert.equal(error.statusCode, 400);
        assert.deepEqual(error.toJSON(), wrong.toJSON());
        assert.deepEqual(error.toJSON().info, { reason: "credentials" });
      }
      assert.equal(f.of("pickup").length, 2);
      assert.equal(f.signed.length, 1);
    });

    it("refuses another account's right password to a session that proved one, and signs nothing", async () => {
      const f = fixture();
      await f.request();
      // Another username has an account with the same password, on whatever
      // root the command works out for it.
      const seen = [];
      const original = f.options.aggregateFn;
      f.options.aggregateFn = (set) => async (root, where = {}) => {
        if (where.domain == "account" && root != accountRoot) {
          seen.push(root);
          return {
            lastEventNumber: 1,
            state: {
              password: "hashed-password",
              outcome: "registered",
              account: { ...account, root },
              principal,
            },
          };
        }
        return original(set)(root, where);
      };

      const error = await thrownBy(() =>
        f.request({ username: "another-name", password })
      );

      assert.equal(seen.length, 1);
      // Its password was compared and found right.
      assert.equal(await deps.compare.lastCall.returnValue, true);
      assert.equal(error.statusCode, 400);
      assert.deepEqual(error.toJSON().info, { reason: "credentials" });
      assert.equal(f.signed.length, 1);
      assert.equal(f.upgrades.size, 1);
    });

    it("can be asked again five times, and not a sixth, right password or wrong", async () => {
      const f = fixture();
      await f.request();
      // Five more tries within the caller's limit would be refused by it, so
      // each comes after the window.
      for (let i = 0; i < 5; i++) {
        clock.tick(15 * 60 * 1000);
        if (i % 2) await thrownBy(() => f.request({ username, password: "wrong" }));
        else assert.equal((await f.request()).status, 202);
      }
      clock.tick(15 * 60 * 1000);
      deps.compare.resetHistory();

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.toJSON().info, { reason: "pickup-attempts" });
      assert.equal(deps.compare.callCount, 0);
      assert.equal(f.of("pickup").length, 5);
    });

    it("compares one password for each pickup when several are tried at the same moment", async () => {
      const f = fixture();
      await f.request();
      deps.compare.resetHistory();

      // From three callers, so that none waits for another's count.
      const results = await Promise.all(
        [1, 2, 3].map((n) =>
          f.request(payload, { callerHmac: caller(n) }).catch((error) => error)
        )
      );

      assert.equal(results.filter((r) => r.status == 202).length, 1);
      assert.equal(results.filter((r) => r.statusCode == 412).length, 2);
      assert.equal(deps.compare.callCount, 1);
      assert.equal(f.of("pickup").length, 1);
    });
  });

  it("accepts one of two right passwords sent at the same moment, and answers the other from it without a pickup", async () => {
    const f = fixture();

    // From two callers, so that neither waits for the other's count.
    const replies = await Promise.all(
      [1, 2].map((n) => f.request(payload, { callerHmac: caller(n) }))
    );

    assert.deepEqual(
      replies.map((reply) => reply.status),
      [202, 202]
    );
    assert.equal(f.of("authenticate").length, 1);
    assert.equal(f.of("pickup").length, 0);
    assert.equal(f.of("complete").length, 1);
    assert.equal(f.upgrades.size, 1);
  });

  it("does the work once when the request and the notice run at the same moment", async () => {
    const f = fixture({ push: true });

    const reply = await f.request();
    const completion = await f.pushed();

    assert.deepEqual(f.order, ["authenticate", ...steps, "access", "answered"]);
    assert.equal(f.upgrades.size, 1);
    assert.deepEqual(completion, f.kept.get(`${f.proof().hash} complete`)[0]);
    assert.equal(reply.status, 202);
    // Only the request signed.
    assert.equal(f.signed.length, 1);
  });

  it("finishes a pushed proof without signing, and the same password then gets the token", async () => {
    const f = fixture();
    f.fail.step = "session-upgrade";
    f.fail.error = new Error("the command was not reached");
    await thrownBy(f.request);
    f.fail.step = undefined;

    const completion = await f.runEvent({ rule, event: f.proof() });

    assert.equal(completion.payload.outcome, "completed");
    assert.deepEqual(f.signed, []);
    const reply = await f.request();
    assert.equal(reply.body._tokens[0].value, "signed-token-1");
  });

  it("writes the same steps when the work is run again", async () => {
    const f = fixture();
    await f.request();

    await rerun({
      options: f.options,
      rule,
      event: f.proof(),
      countsFn: f.counts,
    });

    assert.deepEqual(f.order, ["authenticate", ...steps, "access", "answered"]);
  });

  describe("a session that session.upgrade refuses for good", () => {
    const refusals = [
      {
        reason: "session-has-account",
        statusCode: 409,
        message: "This session already has an account.",
      },
      {
        reason: "session-terminated",
        statusCode: 400,
        message: "This session is terminated.",
      },
    ];
    for (const { reason, statusCode, message } of refusals) {
      it(`ends the sign-in as ${reason}, says so each time it is asked, and signs nothing`, async () => {
        const f = fixture();
        f.fail.step = "session-upgrade";
        f.fail.error = Object.assign(new Error(message), {
          statusCode,
          publicInfo: { reason },
        });

        const errors = [await thrownBy(f.request), await thrownBy(f.request)];

        for (const error of errors) {
          assert.equal(error.statusCode, statusCode);
          assert.deepEqual(error.toJSON().info, { reason });
        }
        const [complete] = f.kept.get(`${f.proof().hash} complete`);
        assert.deepEqual(complete.payload, {
          source: f.proof().hash,
          outcome: reason,
        });
        assert.equal(f.of("complete").length, 1);
        assert.deepEqual(f.signed, []);
        // The notice finds the work done.
        assert.deepEqual(
          await f.runEvent({ rule, event: f.proof() }),
          complete
        );
      });
    }

    it("does not take any other failure of the upgrade for one", async () => {
      for (const refusal of [{ statusCode: 409 }, { statusCode: 400 }, {}]) {
        const f = fixture();
        f.fail.step = "session-upgrade";
        f.fail.error = Object.assign(new Error("refused"), refusal);

        assert.equal(await thrownBy(f.request), f.fail.error);
        assert.equal(f.of("complete").length, 0);
      }
    });
  });

  describe("a sign-in that carries a merge", () => {
    const old = "session-principal";
    const roles = [{ id: "SceneAdmin" }];
    // What `session.save` works out: the account's principal takes the
    // roles, the session's gives them up at the number it had, and takes the
    // account principal's place in a group.
    const merge = (number = 3) => [
      {
        domain: "group",
        service: "core",
        action: "replace-admins",
        root: "some-group",
        payload: { admins: [old, principal.root] },
      },
      {
        domain: "principal",
        service: "core",
        action: "add-roles",
        root: principal.root,
        payload: { roles },
      },
      {
        domain: "principal",
        service: "core",
        action: "remove-roles",
        root: old,
        correctNumber: number,
        payload: { roles },
      },
    ];
    const carried = ["carried:core.principal", "carried:core.group"];
    // The session's own principal, with as many events as `number` says.
    const withPrincipal = (f, number = 3) =>
      f.events("core.principal").push(
        ...Array.from({ length: number }, (_, n) => ({
          headers: { root: old, action: "add-roles", number: n },
          payload: {},
        }))
      );

    it("keeps the merge in the proof, and writes it before the session is given the account, the numbered store first", async () => {
      const f = fixture();
      withPrincipal(f);

      const reply = await f.request(payload, { events: merge() });

      assert.equal(reply.status, 202);
      assert.deepEqual(f.order, [
        "authenticate",
        ...carried,
        ...steps,
        "access",
        "answered",
      ]);
      assert.deepEqual(f.proof().payload.events, merge());
      assert.deepEqual(
        f.events("core.principal").slice(3).map((e) => [e.headers.root, e.headers.action]),
        [
          [principal.root, "add-roles"],
          [old, "remove-roles"],
        ]
      );
      assert.equal(f.events("core.group").length, 1);
      // The same again writes the merge no second time.
      await f.request(payload, { events: merge() });
      assert.equal(f.events("core.principal").length, 5);
    });

    it("writes the same merge once when the request and the notice run at one moment", async () => {
      const f = fixture({ push: true });
      withPrincipal(f);

      await f.request(payload, { events: merge() });
      await f.pushed();

      assert.equal(f.events("core.principal").length, 5);
      assert.equal(f.events("core.group").length, 1);
      assert.equal(f.upgrades.size, 1);
    });

    it("ends a merge that went stale with nothing written and the session left as it was, and says so each time", async () => {
      const f = fixture();
      // The session's principal changed after the merge was worked out.
      withPrincipal(f, 4);

      const error = await thrownBy(() => f.request(payload, { events: merge() }));

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.toJSON().info, { reason: "stale-merge" });
      assert.deepEqual(f.order, ["authenticate", "complete"]);
      assert.equal(f.events("core.principal").length, 4);
      assert.equal(f.events("core.group").length, 0);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
      const [complete] = f.kept.get(`${f.proof().hash} complete`);
      assert.deepEqual(complete.payload, {
        source: f.proof().hash,
        outcome: "stale-merge",
      });
      // The notice finds it ended.
      assert.deepEqual(await f.runEvent({ rule, event: f.proof() }), complete);
    });

    it("proves the password again after a stale merge, with the merge worked out anew, at the cost of a pickup", async () => {
      const f = fixture();
      withPrincipal(f, 4);
      await thrownBy(() => f.request(payload, { events: merge() }));

      // A wrong password proves nothing again.
      const wrong = await thrownBy(() =>
        f.request({ username, password: "wrong" }, { events: merge(4) })
      );
      assert.deepEqual(wrong.toJSON().info, { reason: "credentials" });
      assert.equal(f.of("authenticate").length, 1);

      const reply = await f.request(payload, { events: merge(4) });

      assert.equal(reply.status, 202);
      const [, again] = f.of("authenticate");
      assert.equal(again.payload.authenticationNumber, again.headers.number);
      assert.deepEqual(again.payload.events, merge(4));
      assert.equal(f.of("pickup").length, 2);
      assert.equal(f.events("core.principal").length, 6);
      assert.equal(f.upgrades.size, 1);
      assert.deepEqual(f.signed.length, 1);
      // Asked once more, it is picked up from the second proof.
      const before = f.events("core.principal").length;
      assert.equal((await f.request(payload, { events: merge(6) })).status, 202);
      assert.equal(f.of("authenticate").length, 2);
      assert.equal(f.events("core.principal").length, before);
    });

    it("does not take another store's refusal, or the principal's for another reason, for a stale merge", async () => {
      const f = fixture();
      withPrincipal(f);
      f.fail.step = "carried:core.group";
      f.fail.error = stale();
      assert.equal(
        await thrownBy(() => f.request(payload, { events: merge() })),
        f.fail.error
      );

      const g = fixture();
      withPrincipal(g);
      g.fail.step = "carried:core.principal";
      g.fail.error = Object.assign(new Error("unavailable"), { statusCode: 503 });
      assert.equal(
        await thrownBy(() => g.request(payload, { events: merge() })),
        g.fail.error
      );
      assert.equal(g.of("complete").length, 0);
    });

    it("writes the merge before a session that has another account is refused", async () => {
      const f = fixture();
      withPrincipal(f);
      f.fail.step = "session-upgrade";
      f.fail.error = Object.assign(new Error("refused"), {
        statusCode: 409,
        publicInfo: { reason: "session-has-account" },
      });

      const error = await thrownBy(() => f.request(payload, { events: merge() }));

      assert.deepEqual(error.toJSON().info, { reason: "session-has-account" });
      assert.deepEqual(f.order, ["authenticate", ...carried, "complete"]);
    });
  });

  describe("an account that asks for a second proof", () => {
    const spent = () =>
      deps.invalidArgumentError.message("This sign-in ran out. Start it again.", {
        info: { reason: "factor-spent" },
      });
    const merge = [
      {
        domain: "principal",
        service: "core",
        action: "add-roles",
        root: principal.root,
        payload: { roles: [{ id: "SceneAdmin" }] },
      },
    ];

    it("asks for a code of the account's authenticator app when that is its second proof, and names the account it is checked against", async () => {
      const f = fixture({ factor: "app" });

      await f.request(payload);

      const proof = f.proof();
      assert.deepEqual(proof.payload.required, { method: "app" });
      assert.deepEqual(proof.payload.factorAccount, account);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });

    it("writes the proof with what is still owed, gives the session nothing, and answers with the second challenge and no access token", async () => {
      const f = fixture({ factor: true });

      const reply = await f.request(payload, { events: merge });

      assert.deepEqual(f.order, [
        "authenticate",
        "complete",
        "issue-factor",
        "answered",
      ]);
      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body, {
        receipt: { challenge: factorChallenge },
        required: { method: "email" },
        _tokens: [{ type: "challenge", value: "factor-token-1" }],
        _revoke: undefined,
      });
      const proof = f.proof();
      assert.deepEqual(proof.payload.required, { method: "email" });
      // What the sign-in is to write and give stays in the proof, for the
      // second challenge to carry.
      assert.deepEqual(proof.payload.events, merge);
      assert.deepEqual(proof.payload.upgrade, { account, principal });
      assert.equal(f.events("core.principal").length, 0);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
      const [complete] = f.kept.get(`${proof.hash} complete`);
      assert.deepEqual(complete.payload, {
        source: proof.hash,
        outcome: "next-factor",
      });
      // The second challenge is asked for by the proof's root, and nothing else.
      assert.deepEqual(f.factors, [{ proof: proof.headers.root }]);
    });

    it("gives a notice's run nothing to hand out: it ends the proof the same and asks for no challenge", async () => {
      const f = fixture({ factor: true, push: true });

      await f.request();
      await f.pushed();

      assert.equal(f.of("complete").length, 1);
      assert.equal(f.factors.length, 1);
    });

    it("answers a caller whose answer was lost with the same challenge, asked for once, at the cost of a pickup", async () => {
      const f = fixture({ factor: true });
      await f.request();

      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body.receipt, { challenge: factorChallenge });
      assert.deepEqual(reply.body.required, { method: "email" });
      assert.equal(f.of("authenticate").length, 1);
      assert.equal(f.of("pickup").length, 1);
      // Once by the first request, once by the second.
      assert.equal(f.factors.length, 2);
      assert.deepEqual(f.signed, []);
    });

    it("proves the password again when the second challenge ran out, and answers with a new one", async () => {
      const f = fixture({ factor: true });
      await f.request();
      // The second challenge expired, or was answered wrong too many times.
      f.fail.step = "issue-factor";
      f.fail.error = spent();
      const release = f.options.addFn;
      // It is refused for the old proof only: the new one gets a challenge.
      f.options.addFn = async (sent) => {
        const result = await release(sent);
        if (sent.eventData[0].event.headers.action == "authenticate")
          f.fail.step = undefined;
        return result;
      };

      const reply = await f.request(payload, { events: merge });

      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body.required, { method: "email" });
      const [, again] = f.of("authenticate");
      assert.equal(again.payload.authenticationNumber, again.headers.number);
      assert.deepEqual(again.payload.required, { method: "email" });
      assert.deepEqual(again.payload.events, merge);
      assert.equal(f.of("pickup").length, 1);
      assert.equal(f.of("complete").length, 2);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });

    it("proves the password again, and signs in, when the account stopped asking for a second proof after the first proof", async () => {
      const f = fixture({ factor: true });
      await f.request();
      f.events("core.account").push({
        headers: { root: accountRoot, action: "disable-two-factor", number: 3 },
        payload: { twoFactor: { enabled: false } },
      });

      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body.receipt, { account });
      const [, again] = f.of("authenticate");
      assert.equal(again.payload.required, undefined);
      // No challenge was asked for again.
      assert.equal(f.factors.length, 1);
      assert.equal(f.upgrades.size, 1);
      assert.equal(f.signed.length, 1);
    });

    it("does not take any other refusal of the second challenge for one that ran out", async () => {
      const f = fixture({ factor: true });
      await f.request();
      f.fail.step = "issue-factor";
      f.fail.error = Object.assign(new Error("Unavailable."), { statusCode: 503 });

      const error = await thrownBy(() => f.request());

      assert.equal(error.statusCode, 503);
      assert.equal(f.of("authenticate").length, 1);
    });

    it("refuses another account's right password to a session whose proof asks for a second, before any challenge is asked for", async () => {
      const f = fixture({ factor: true });
      await f.request();
      // Another username has an account with the same password.
      const original = f.options.aggregateFn;
      f.options.aggregateFn = (set) => async (root, where = {}) =>
        where.domain == "account" && root != accountRoot
          ? {
              lastEventNumber: 1,
              state: {
                password: "hashed-password",
                outcome: "registered",
                account: { ...account, root },
                principal,
              },
            }
          : original(set)(root, where);

      const error = await thrownBy(() =>
        f.request({ username: "another-name", password })
      );

      assert.deepEqual(error.toJSON().info, { reason: "credentials" });
      // Only the first request asked for a challenge.
      assert.equal(f.factors.length, 1);
    });

    it("signs in at once, as before, when the account asks for no second proof", async () => {
      const f = fixture();

      const reply = await f.request();

      assert.deepEqual(reply.body.receipt, { account });
      assert.equal(f.proof().payload.required, undefined);
      assert.deepEqual(f.factors, []);
    });
  });

  it("keeps the proof when signing fails, and the same password then gets the token", async () => {
    const f = fixture();
    f.fail.step = "access";
    f.fail.error = new Error("the key was not reached");

    assert.equal(await thrownBy(f.request), f.fail.error);
    f.fail.step = undefined;
    const reply = await f.request();

    assert.equal(reply.status, 202);
    assert.equal(f.of("authenticate").length, 1);
    assert.equal(f.of("pickup").length, 1);
  });
});
