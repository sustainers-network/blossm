import assert from "node:assert/strict";
import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";
import rerun from "@blossm/command-event/rerun.js";
import { fake, replace, restore, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

// What the challenge store does with the events this command writes. The
// build of a procedure holds only that procedure's files, so the store's own
// handlers can't be imported here.
const merge = (state, payload) => ({ ...state, ...payload });
const handlers = {
  issue: merge,
  answer: merge,
  complete: merge,
  fail: (state) => ({ ...state, attempts: (state.attempts || 0) + 1 }),
  pickup: (state) => ({
    ...state,
    pickupAttempts: (state.pickupAttempts || 0) + 1,
  }),
};

const rule = "answer.challenge.core";
const code = "123456";
const now = Date.parse("2026-10-23T12:00:00.000Z");
const expires = new Date(now + 60000).toISOString();
const root = "challenge-root";
const session = { root: "session-root", service: "core", network: "some.network" };
const context = { challenge: { root }, session };
const account = { root: "account-root", service: "core", network: "some.network" };
const principal = {
  root: "account-principal",
  service: "core",
  network: "some.network",
};
const claims = { iss: "some-iss", aud: "some-aud", exp: "2027-01-01T00:00:00.000Z" };

// What a session saved to an existing account carries: the account's
// principal takes the session principal's roles, the session principal gives
// them up at the number it had when that was worked out, and the account
// gets an event. Its place in a group is not an event: it is named to be
// moved, by the command that owns who is in a group.
const carried = [
  { domain: "principal", service: "core", action: "add-roles", root: principal.root, payload: { roles: ["some-role"] } },
  { domain: "principal", service: "core", action: "remove-roles", root: "session-principal", correctNumber: 3, payload: { roles: ["some-role"] } },
  { domain: "account", service: "core", action: "note", root: account.root, payload: { noted: true } },
];
const groupTransfers = [
  {
    group: { root: "group-root", service: "core", network: "some.network" },
    from: { root: "session-principal", service: "core", network: "some.network" },
    to: principal,
  },
];
const steps = [
  "carried:core.principal",
  "carried:core.account",
  "group-move:group-root",
  "session-upgrade",
  "complete",
];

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
// commands as seams, and the order things happen in. The command runtime and
// the event runner are real. `fail` names what fails while it is set.
const fixture = ({ issue = {}, sessionPrincipalEvents = 3, push } = {}) => {
  const stores = new Map();
  const kept = new Map();
  const upgrades = new Map();
  const moves = new Map();
  const order = [];
  const signed = [];
  const fail = {};
  let pushed;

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

  write("core.challenge", [
    {
      event: {
        headers: { root, action: "issue" },
        payload: {
          code: "hashed-code",
          expires,
          events: carried,
          // The place in a group goes with the merge, and with no other
          // events a challenge is issued with.
          ...(!issue.events && { groupTransfers }),
          upgrade: { account, principal },
          claims,
          ...issue,
        },
      },
    },
  ]);
  write(
    "core.principal",
    Array.from({ length: sessionPrincipalEvents }, () => ({
      event: { headers: { root: "session-principal", action: "add-roles" } },
    }))
  );

  const none = () => () => undefined;
  const options = {
    mainFn: main,
    rules: [{ id: rule, action: "answer", domain: "challenge", service: "core" }],
    readStepFn: async ({ operation, step }) => kept.get(`${operation} ${step}`) || [],
    commitStepFn: async ({ domain, service, operation, step, eventData }) => {
      if (fail.step == step) throw fail.error;
      const id = `${operation} ${step}`;
      if (kept.has(id)) return { outcome: "duplicate", events: kept.get(id) };
      kept.set(id, write(`${service}.${domain}`, eventData));
      order.push(step);
      return { outcome: "committed", events: kept.get(id) };
    },
    // The challenge's own store, or the account store, whose handlers merge.
    aggregateFn:
      () =>
      async (root, { domain = "challenge", notFoundThrows = true } = {}) => {
        const written = events(`core.${domain}`).filter(
          (e) => e.headers.root == root
        );
        if (!written.length && !notFoundThrows) return;
        return {
          lastEventNumber: written.length - 1,
          state: written.reduce(
            (state, e) =>
              (domain == "challenge" ? handlers[e.headers.action] : merge)(
                state,
                e.payload
              ),
            {}
          ),
        };
      },
    queryAggregatesFn: none,
    readFactFn: none,
    streamFactFn: none,
    countFn: none,
    // The two session commands. The upgrade's store drops a second send with
    // the same idempotency value, which a step always sends.
    commandFn: (set) => async (command) => {
      if (command.name == "upgrade") {
        if (fail.step == "session-upgrade") throw fail.error;
        if (!upgrades.has(set.idempotency)) {
          upgrades.set(set.idempotency, command.payload);
          order.push("session-upgrade");
        }
        return { body: { context: { ...set.context, ...command.payload } } };
      }
      // The command that owns who is in a group, asked to move a place. It
      // finds a place that is moved and writes nothing, so a second send
      // changes nothing.
      if (command.name == "change-principals") {
        if (fail.step == command.step) throw fail.error;
        if (!moves.has(set.idempotency)) {
          moves.set(set.idempotency, {
            domain: command.domain,
            root: command.root,
            options: command.options,
          });
          order.push(command.step);
        }
        return { statusCode: 202 };
      }
      assert.equal(command.name, "access");
      if (fail.step == "access") throw fail.error;
      order.push("access");
      signed.push({ context: command.context, claims: command.claims });
      return {
        body: {
          context: command.context,
          _tokens: [{ type: "access", value: `signed-token-${signed.length}` }],
        },
      };
    },
    // The challenge's own store, written directly by a request.
    addFn: async ({ domain, service, eventData }) => {
      if (fail.step == "answer") throw fail.error;
      const stored = write(`${service}.${domain}`, eventData);
      for (const event of stored) order.push(event.headers.action);
      // The store publishes a saved answer, and its notice reaches the command
      // while the request is still at work.
      if (push && stored[0].headers.action == "answer")
        pushed = runEvent({ rule, event: stored[0] });
      return { body: { outcomes: stored.map(() => "committed"), events: stored } };
    },
    eventFn: async ({ root, number }) =>
      events("core.challenge").find(
        (e) => e.headers.root == root && e.headers.number == number
      ),
  };
  const runEvent = run(options);
  const request = async (sent = code) => {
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
    await commandPost({ ...options, runEventFn: runEvent })(
      { body: { payload: { code: sent }, context, headers: {} } },
      res
    );
    return reply;
  };
  const answer = () =>
    events("core.challenge").find((e) => e.headers.action == "answer");
  const counts = async () =>
    Object.fromEntries([
      ...[...stores].map(([store, written]) => [store, written.length]),
      ["upgrades", upgrades.size],
    ]);
  // Everything any store holds, as text.
  const stored = () => JSON.stringify([[...stores], [...kept], [...upgrades]]);
  return {
    write,
    request,
    runEvent,
    options,
    order,
    signed,
    fail,
    events,
    kept,
    upgrades,
    moves,
    answer,
    counts,
    stored,
    pushed: () => pushed,
  };
};

describe("Challenge consumption through the command runtime", () => {
  let clock;
  let environment;
  beforeEach(() => {
    environment = { ...process.env };
    Object.assign(process.env, {
      DOMAIN: "challenge",
      SERVICE: "core",
      NETWORK: "some.network",
      PROCEDURE: "command",
      NAME: "answer",
      OPERATION_HASH: "answer-operation",
    });
    clock = useFakeTimers({ now, toFake: ["Date"] });
    replace(
      deps,
      "compare",
      fake(async (sent) => sent == code)
    );
  });
  afterEach(() => {
    restore();
    clock.restore();
    for (const key of Object.keys(process.env))
      if (!(key in environment)) delete process.env[key];
    Object.assign(process.env, environment);
  });

  it("writes the answer, then what it carries, then the upgrade and the completion, and only then signs and answers", async () => {
    const f = fixture();

    const reply = await f.request();

    // No pickup: the first answer costs none of them.
    assert.deepEqual(f.order, ["answer", ...steps, "access", "answered"]);

    const answer = f.answer();
    assert.equal(answer.headers.number, 1);
    assert.deepEqual(answer.payload, {
      answered: new Date(now).toISOString(),
      answerNumber: 1,
      events: carried,
      groupTransfers,
      upgrade: { account, principal },
      claims,
    });

    // The principal's two events are one step, and so one transaction.
    assert.deepEqual(
      f.kept
        .get(`${answer.hash} carried:core.principal`)
        .map((e) => [e.headers.root, e.headers.action, e.headers.number]),
      [
        [principal.root, "add-roles", 0],
        ["session-principal", "remove-roles", 3],
      ]
    );
    assert.deepEqual([...f.upgrades.values()], [{ account, principal }]);

    const [complete] = f.kept.get(`${answer.hash} complete`);
    assert.equal(complete.headers.root, root);
    assert.equal(complete.headers.action, "complete");
    assert.equal(complete.headers.number, 2);
    assert.deepEqual(complete.payload, {
      source: answer.hash,
      outcome: "completed",
      session,
      principal,
      account,
    });

    // The token is for the session as upgraded, with the claims the challenge
    // kept from the token it was issued for.
    assert.deepEqual(f.signed, [
      { context: { ...context, principal, account }, claims },
    ]);
    assert.equal(reply.status, 202);
    assert.deepEqual(reply.body.context, { ...context, principal, account });
    assert.deepEqual(reply.body._tokens, [
      { type: "access", value: "signed-token-1" },
    ]);
    assert.deepEqual(reply.body._revoke, [
      { type: "challenge", network: "some.network" },
    ]);

    // Neither the code nor a token is in anything stored.
    assert(!f.stored().includes(code));
    assert(!f.stored().includes("signed-token"));
  });

  for (const step of steps) {
    it(`answers nothing when ${step} fails, and the same code then finishes the sign-in once`, async () => {
      const f = fixture();
      f.fail.step = step;
      f.fail.error = new Error("the store was not reached");

      const error = await thrownBy(f.request);

      // The answer is written, and nothing was answered: no token, and the
      // challenge cookie is not revoked.
      assert.equal(error, f.fail.error);
      assert.deepEqual(f.order, ["answer", ...steps.slice(0, steps.indexOf(step))]);
      assert.deepEqual(f.signed, []);

      f.fail.step = undefined;
      const reply = await f.request();

      // No second answer, one pickup, each step once, and the token in this
      // response.
      const at = steps.indexOf(step);
      assert.deepEqual(f.order, [
        "answer",
        ...steps.slice(0, at),
        "pickup",
        ...steps.slice(at),
        "access",
        "answered",
      ]);
      assert.deepEqual(
        f.events("core.challenge").map((e) => e.headers.action),
        ["issue", "answer", "pickup", "complete"]
      );
      assert.equal(f.upgrades.size, 1);
      assert.equal(reply.status, 202);
      assert.deepEqual(reply.body.context, { ...context, principal, account });
      assert.equal(reply.body._tokens[0].value, "signed-token-1");
      assert.equal(reply.body._revoke[0].type, "challenge");
    });
  }

  it("keeps the challenge cookie when signing fails, and the same code then gets the token", async () => {
    const f = fixture();
    f.fail.step = "access";
    f.fail.error = new Error("the signing key was not reached");

    const error = await thrownBy(f.request);

    // Everything is written and nothing is answered, so nothing is revoked.
    assert.equal(error, f.fail.error);
    assert.deepEqual(f.order, ["answer", ...steps]);

    f.fail.step = undefined;
    const reply = await f.request();

    assert.deepEqual(f.order, ["answer", ...steps, "pickup", "access", "answered"]);
    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens[0].value, "signed-token-1");
    assert.equal(reply.body._revoke[0].type, "challenge");
  });

  it("can be asked again through four failed signings, and not a sixth time", async () => {
    const f = fixture();
    f.fail.step = "access";
    f.fail.error = new Error("the signing key was not reached");

    // The first answer, then four tries at picking it up.
    for (let i = 0; i < 5; i++) assert.equal(await thrownBy(f.request), f.fail.error);

    f.fail.step = undefined;
    const reply = await f.request();
    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens[0].value, "signed-token-1");

    // Five pickups are used. The next is refused before the code is compared
    // or anything is signed or written, right code or not.
    const compared = deps.compare.callCount;
    const before = await f.counts();
    for (const sent of [code, "000000"]) {
      const error = await thrownBy(() => f.request(sent));
      assert.equal(error.statusCode, 409);
      assert.equal(error.info().reason, "pickup-attempts");
      assert.equal(
        error.message,
        "This sign-in could not be recovered. Ask for a new code."
      );
    }
    assert.equal(deps.compare.callCount, compared);
    assert.deepEqual(await f.counts(), before);
    assert.equal(f.signed.length, 1);
    assert.equal(
      f.events("core.challenge").filter((e) => e.headers.action == "pickup").length,
      5
    );
  });

  it("signs again for a caller whose answer was lost, and writes one pickup and nothing more", async () => {
    const f = fixture();

    await f.request();
    const before = await f.counts();
    const reply = await f.request();

    assert.deepEqual(await f.counts(), {
      ...before,
      "core.challenge": before["core.challenge"] + 1,
    });
    const pickup = f.events("core.challenge").at(-1);
    assert.equal(pickup.headers.action, "pickup");
    assert.equal(pickup.headers.number, 3);
    assert.deepEqual(Object.keys(pickup.payload), ["attemptId"]);
    assert.equal(reply.status, 202);
    assert.deepEqual(reply.body.context, { ...context, principal, account });
    assert.equal(reply.body._tokens[0].value, "signed-token-2");
    assert.equal(reply.body._revoke[0].type, "challenge");
    // The same context and claims as the first time.
    assert.deepEqual(f.signed[1], f.signed[0]);
  });

  it("picks an accepted answer up after the code's window has passed", async () => {
    const f = fixture();
    f.fail.step = "complete";
    f.fail.error = new Error("the store was not reached");
    await thrownBy(f.request);
    f.fail.step = undefined;

    clock.tick(60 * 60 * 1000);
    const reply = await f.request();

    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens[0].value, "signed-token-1");
  });

  it("refuses a wrong code for an accepted answer, at the cost of a pickup", async () => {
    const f = fixture();
    await f.request();
    const before = await f.counts();

    const error = await thrownBy(() => f.request("000000"));

    assert.equal(error.statusCode, 409);
    assert.equal(error.info().reason, "wrong");
    assert.deepEqual(await f.counts(), {
      ...before,
      "core.challenge": before["core.challenge"] + 1,
    });
    assert.equal(f.order.at(-1), "pickup");
    assert.equal(f.signed.length, 1);
  });

  it("compares one code for each pickup when several are tried at the same moment", async () => {
    const f = fixture();
    await f.request();
    const compared = deps.compare.callCount;

    const results = await Promise.allSettled([
      f.request("000001"),
      f.request("000002"),
      f.request("000003"),
    ]);

    // One got the number and was compared. The others learned nothing.
    assert.equal(deps.compare.callCount, compared + 1);
    assert.equal(results.filter((r) => r.reason.statusCode === 412).length, 2);
    assert.equal(
      results.find((r) => r.reason.statusCode !== 412).reason.info().reason,
      "wrong"
    );
    assert.equal(
      f.events("core.challenge").filter((e) => e.headers.action == "pickup").length,
      1
    );
  });

  it("stores one completion when pickups, the first request's work and the notice run at the same moment", async () => {
    const f = fixture();
    f.fail.step = "carried:core.principal";
    f.fail.error = new Error("the store was not reached");
    await thrownBy(f.request);
    f.fail.step = undefined;

    const [first, second, completion] = await Promise.allSettled([
      f.request(),
      f.request(),
      f.runEvent({ rule, event: f.answer() }),
    ]);

    // One pickup got the number and its token; the other lost it.
    assert.deepEqual(
      [first.status, second.status].sort(),
      ["fulfilled", "rejected"]
    );
    assert.equal(completion.status, "fulfilled");
    assert.deepEqual(f.order.filter((entry) => steps.includes(entry)), steps);
    assert.deepEqual(
      f.events("core.challenge").map((e) => e.headers.action).sort(),
      ["answer", "complete", "issue", "pickup"]
    );
    assert.equal(f.upgrades.size, 1);
    assert.equal(f.signed.length, 1);
  });

  it("finishes a pushed answer without signing, and the next right code gets the token", async () => {
    const f = fixture();
    f.fail.step = "carried:core.principal";
    f.fail.error = new Error("the store was not reached");
    await thrownBy(f.request);
    f.fail.step = undefined;

    // The event's notice, with nobody waiting.
    const completion = await f.runEvent({ rule, event: f.answer() });

    assert.deepEqual(f.order, ["answer", ...steps]);
    assert.equal(completion.payload.outcome, "completed");
    assert.deepEqual(f.signed, []);

    const reply = await f.request();

    assert.deepEqual(f.order, ["answer", ...steps, "pickup", "access", "answered"]);
    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens[0].value, "signed-token-1");
  });

  it("does the work once when the request and the notice run at the same moment", async () => {
    const f = fixture({ push: true });

    const reply = await f.request();
    const completion = await f.pushed();

    assert.deepEqual(f.order, ["answer", ...steps, "access", "answered"]);
    assert.equal(f.upgrades.size, 1);
    assert.equal(f.events("core.challenge").length, 3);
    assert.deepEqual(completion, f.kept.get(`${f.answer().hash} complete`)[0]);
    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens[0].value, "signed-token-1");
    // Only the request signed.
    assert.equal(f.signed.length, 1);
  });

  it("accepts one of two right answers at the same moment, and answers the other from it without a pickup", async () => {
    const f = fixture();

    const replies = await Promise.all([f.request(), f.request()]);

    assert.deepEqual(
      replies.map((reply) => reply.status),
      [202, 202]
    );
    const written = f.events("core.challenge").map((e) => e.headers.action);
    assert.equal(written.filter((action) => action == "answer").length, 1);
    assert.equal(written.includes("pickup"), false);
    assert.equal(f.upgrades.size, 1);
    assert.deepEqual(f.order.filter((entry) => steps.includes(entry)), steps);
  });

  it("writes the same steps when the work is run again", async () => {
    const f = fixture();
    f.fail.step = "carried:core.principal";
    f.fail.error = new Error("the store was not reached");
    await thrownBy(f.request);
    f.fail.step = undefined;

    await rerun({
      options: f.options,
      rule,
      event: f.answer(),
      countsFn: f.counts,
    });

    assert.deepEqual(f.order, ["answer", ...steps]);
  });

  describe("a merge that has gone stale", () => {
    // The session's principal has changed since the merge was worked out.
    const staleFixture = () => fixture({ sessionPrincipalEvents: 4 });

    it("ends the answer as a stale merge before anything else is written, and says so with a 409", async () => {
      const f = staleFixture();

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.equal(error.info().reason, "stale-merge");
      assert.deepEqual(f.order, ["answer", "complete"]);
      const [complete] = f.kept.get(`${f.answer().hash} complete`);
      assert.deepEqual(complete.payload, {
        source: f.answer().hash,
        outcome: "stale-merge",
      });
      assert.equal(f.events("core.principal").length, 4);
      assert.equal(f.events("core.account").length, 0);
      assert.equal(f.moves.size, 0);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });

    it("answers the same 409 when it is asked again, and writes only the pickup", async () => {
      const f = staleFixture();
      await thrownBy(f.request);
      const before = await f.counts();

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.equal(error.info().reason, "stale-merge");
      assert.deepEqual(await f.counts(), {
        ...before,
        "core.challenge": before["core.challenge"] + 1,
      });
      assert.deepEqual(f.signed, []);
    });

    it("is finished by the notice too, which is then not sent again", async () => {
      const f = staleFixture();
      f.fail.step = "complete";
      f.fail.error = new Error("the store was not reached");
      await thrownBy(f.request);
      f.fail.step = undefined;

      const completion = await f.runEvent({ rule, event: f.answer() });

      assert.equal(completion.payload.outcome, "stale-merge");
      assert.deepEqual(f.order, ["answer", "complete"]);
    });

    it("does not take another store's refusal, or the principal's for another reason, for a stale merge", async () => {
      const f = fixture();
      f.fail.step = "carried:core.account";
      f.fail.error = stale();
      assert.equal(await thrownBy(f.request), f.fail.error);

      f.fail.step = "carried:core.principal";
      f.fail.error = Object.assign(new Error("unavailable"), { statusCode: 503 });
      assert.equal(await thrownBy(f.request), f.fail.error);

      assert(!f.order.includes("complete"));
    });
  });

  describe("a session that was given another account since the challenge was issued", () => {
    // `session.upgrade` refuses it, each time it is asked.
    const takenFixture = () => {
      const f = fixture();
      f.fail.step = "session-upgrade";
      f.fail.error = Object.assign(
        new Error("This session already has an account."),
        { statusCode: 409, publicInfo: { reason: "session-has-account" } }
      );
      return f;
    };

    it("ends the answer once what it carried is written, and says so with a 409 and no token", async () => {
      const f = takenFixture();

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.equal(error.info().reason, "session-has-account");
      assert.deepEqual(f.order, [
        "answer",
        ...steps.filter((step) => step != "session-upgrade"),
      ]);
      const [complete] = f.kept.get(`${f.answer().hash} complete`);
      assert.deepEqual(complete.payload, {
        source: f.answer().hash,
        outcome: "session-has-account",
      });
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });

    it("answers the same 409 when it is asked again, and writes only the pickup", async () => {
      const f = takenFixture();
      await thrownBy(f.request);
      const before = await f.counts();

      const error = await thrownBy(f.request);

      assert.equal(error.info().reason, "session-has-account");
      assert.deepEqual(await f.counts(), {
        ...before,
        "core.challenge": before["core.challenge"] + 1,
      });
      assert.deepEqual(f.signed, []);
    });

    it("is finished by the notice too, which is then not sent again", async () => {
      const f = takenFixture();
      const error = f.fail.error;
      f.fail.step = "complete";
      f.fail.error = new Error("the store was not reached");
      await thrownBy(f.request);
      f.fail.step = "session-upgrade";
      f.fail.error = error;

      const completion = await f.runEvent({ rule, event: f.answer() });

      assert.equal(completion.payload.outcome, "session-has-account");
    });

    it("does not take any other refusal of the upgrade for it", async () => {
      for (const refusal of [
        { statusCode: 409 },
        { statusCode: 400 },
        { statusCode: 400, publicInfo: { reason: "some-other-reason" } },
      ]) {
        const f = fixture();
        f.fail.step = "session-upgrade";
        f.fail.error = Object.assign(new Error("refused"), refusal);

        assert.equal(await thrownBy(f.request), f.fail.error);
        assert(!f.order.includes("complete"));
      }
    });
  });

  describe("a session that ended after its answer was accepted", () => {
    // `session.upgrade` refuses it, each time it is asked.
    const endedFixture = () => {
      const f = fixture();
      f.fail.step = "session-upgrade";
      f.fail.error = Object.assign(new Error("This session is terminated."), {
        statusCode: 400,
        publicInfo: { reason: "session-terminated" },
      });
      return f;
    };

    it("ends the answer once what it carried is written, and says so with a 400 and no token, each time it is asked", async () => {
      const f = endedFixture();

      const errors = [await thrownBy(f.request), await thrownBy(f.request)];

      for (const error of errors) {
        assert.equal(error.statusCode, 400);
        assert.equal(error.info().reason, "session-terminated");
      }
      const [complete] = f.kept.get(`${f.answer().hash} complete`);
      assert.deepEqual(complete.payload, {
        source: f.answer().hash,
        outcome: "session-terminated",
      });
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });

    it("is finished by the notice too, which is then not sent again", async () => {
      const f = endedFixture();

      const completion = await f.runEvent({ rule, event: (await thrownBy(f.request), f.answer()) });

      assert.equal(completion.payload.outcome, "session-terminated");
      // A second notice finds the work done and calls nothing.
      f.fail.error = new Error("called again");
      assert.deepEqual(await f.runEvent({ rule, event: f.answer() }), completion);
    });
  });

  describe("an email attached to a username account", () => {
    // What `account.add-email` has a challenge carry: the address's claim, on
    // a root worked out from it, and the address on the account, numbered
    // from the two events the account had. No upgrade: the session has the
    // account already.
    const claimRoot = "email-claim-root";
    const attach = [
      { domain: "account", service: "core", action: "claim-email", root: claimRoot, correctNumber: 0, payload: { emailHmac: "some-email-hmac", account } },
      { domain: "account", service: "core", action: "set-email", root: account.root, correctNumber: 2, payload: { emailEncrypted: "some-encrypted-email", emailClaim: { ...account, root: claimRoot } } },
    ];
    const other = { ...account, root: "other-account-root" };
    const of = (root, action) => ({ event: { headers: { root, action } } });
    const attaching = ({ accountEvents = 2, before = [] } = {}) => {
      const f = fixture({ issue: { events: attach, upgrade: undefined } });
      f.write("core.account", [
        ...Array.from({ length: accountEvents }, () => of(account.root, "some-action")),
        ...before,
      ]);
      return f;
    };
    const claimedBy = (holder) => ({
      event: {
        headers: { root: claimRoot, action: "claim-email" },
        payload: { emailHmac: "some-email-hmac", account: holder },
      },
    });
    const outcome = (f) =>
      f.kept.get(`${f.answer().hash} complete`)[0].payload.outcome;
    const actions = (f) =>
      f.events("core.account").map((e) => e.headers.action);

    it("writes the claim and the address together once the code is answered, and answers 202 with no token", async () => {
      const f = attaching();

      const reply = await f.request();

      assert.deepEqual(f.order, ["answer", "carried:core.account", "complete", "answered"]);
      assert.deepEqual(actions(f).slice(2), ["claim-email", "set-email"]);
      assert.equal(outcome(f), "completed");
      assert.equal(reply.status, 202);
      assert.equal(reply.body._tokens, undefined);
      assert.equal(reply.body._revoke[0].type, "challenge");
    });

    it("ends as identity-taken when another account was given the address first, writes neither event, and says 409 email-unavailable each time", async () => {
      const f = attaching({ before: [claimedBy(other)] });
      const before = await f.counts();

      for (const pickups of [0, 1]) {
        const error = await thrownBy(f.request);

        assert.equal(error.statusCode, 409);
        assert.deepEqual(error.info(), { reason: "email-unavailable" });
        assert.equal(outcome(f), "identity-taken");
        // The answer and its completion, then a pickup, and nothing else.
        assert.deepEqual(await f.counts(), {
          ...before,
          "core.challenge": before["core.challenge"] + 2 + pickups,
        });
      }
      assert(!f.order.includes("carried:core.account"));
    });

    it("ends as stale-account when the account changed after the code was sent, writes neither event, and says so with a 409", async () => {
      const f = attaching({ accountEvents: 3 });

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.info(), { reason: "stale-account" });
      assert.equal(outcome(f), "stale-account");
      assert.deepEqual(actions(f), ["some-action", "some-action", "some-action"]);
    });

    it("carries on when the address is this account's already, by another code for it", async () => {
      const f = attaching({
        accountEvents: 2,
        before: [claimedBy(account), of(account.root, "set-email")],
      });

      const reply = await f.request();

      assert.equal(reply.status, 202);
      assert.equal(outcome(f), "completed");
      assert.equal(f.events("core.account").length, 4);
    });

    it("is ended by the notice the same way, which is then not sent again", async () => {
      for (const [given, ended] of [
        [{ before: [claimedBy(other)] }, "identity-taken"],
        [{ accountEvents: 3 }, "stale-account"],
      ]) {
        const f = attaching(given);
        f.fail.step = "complete";
        f.fail.error = new Error("the store was not reached");
        await thrownBy(f.request);
        f.fail.step = undefined;

        const completion = await f.runEvent({ rule, event: f.answer() });

        assert.equal(completion.payload.outcome, ended);
        assert.deepEqual(completion.payload, { source: f.answer().hash, outcome: ended });
        assert.deepEqual(await f.runEvent({ rule, event: f.answer() }), completion);
      }
    });

    it("does not take the account store's refusal for another reason for either", async () => {
      const f = attaching();
      f.fail.step = "carried:core.account";
      f.fail.error = Object.assign(new Error("unavailable"), { statusCode: 503 });

      assert.equal(await thrownBy(f.request), f.fail.error);
      assert(!f.order.includes("complete"));
    });
  });

  describe("a sign-up whose email was given an account first", () => {
    // What `session.save` has a new email's challenge carry: the account on
    // the root worked out from the address, numbered 0, and its principal's
    // first role.
    const signUp = [
      { domain: "account", service: "core", action: "register", root: account.root, correctNumber: 0, payload: { emailHmac: "some-email-hmac", account, principal } },
      { domain: "principal", service: "core", action: "add-roles", root: principal.root, payload: { roles: ["AccountAdmin"] } },
    ];

    it("registers the account first, then the rest, when the address has none", async () => {
      const f = fixture({ issue: { events: signUp } });

      const reply = await f.request();

      assert.deepEqual(f.order.slice(0, 4), [
        "answer",
        "carried:core.account",
        "carried:core.principal",
        "session-upgrade",
      ]);
      assert.equal(reply.status, 202);
    });

    it("ends as identity-taken with nothing written for it and no upgrade, and is told to ask for a new code", async () => {
      const f = fixture({ issue: { events: signUp } });
      // The account another sign-up's answer registered a moment before.
      f.write("core.account", [
        {
          event: {
            headers: { root: account.root, action: "register" },
            payload: { account, principal: { ...principal, root: "other-principal" } },
          },
        },
      ]);

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.equal(error.message, "This email isn't available. Ask for a new code.");
      assert.deepEqual(f.order, ["answer", "complete"]);
      assert.equal(f.events("core.account").length, 1);
      assert.equal(f.events("core.principal").length, 3);
      assert.equal(f.upgrades.size, 0);
      assert.deepEqual(f.signed, []);
    });
  });

  describe("a password replaced by a code mailed to the account's address", () => {
    // What `account.recover-password` has a challenge carry: the new
    // password's hash, numbered from the two events the account had.
    const replace = [
      { domain: "account", service: "core", action: "set-password", root: account.root, correctNumber: 2, payload: { password: "some-new-hash" } },
    ];
    const recovering = (accountEvents) => {
      const f = fixture({ issue: { events: replace } });
      f.write(
        "core.account",
        Array.from({ length: accountEvents }, () => ({
          event: { headers: { root: account.root, action: "some-action" } },
        }))
      );
      return f;
    };

    it("writes the hash, then gives the session the account, and signs", async () => {
      const f = recovering(2);

      const reply = await f.request();

      assert.deepEqual(f.order, [
        "answer",
        "carried:core.account",
        "session-upgrade",
        "complete",
        "access",
        "answered",
      ]);
      assert.equal(f.events("core.account").at(-1).headers.action, "set-password");
      assert.equal(reply.body._tokens[0].type, "access");
    });

    it("ends as stale-account when the account changed after the code was sent: no hash, no upgrade, a 409", async () => {
      const f = recovering(3);

      const error = await thrownBy(f.request);

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.info(), { reason: "stale-account" });
      assert.deepEqual(f.order, ["answer", "complete"]);
      assert.equal(f.events("core.account").length, 3);
      assert.equal(f.upgrades.size, 0);
    });
  });

  it("answers without a token when the challenge carries no upgrade", async () => {
    const f = fixture({ issue: { upgrade: undefined, claims: undefined } });

    const reply = await f.request();

    assert.deepEqual(f.order, [
      "answer",
      ...steps.filter((step) => step != "session-upgrade"),
      "answered",
    ]);
    assert.deepEqual(f.kept.get(`${f.answer().hash} complete`)[0].payload, {
      source: f.answer().hash,
      outcome: "completed",
      session,
    });
    assert.equal(reply.status, 202);
    assert.equal(reply.body._tokens, undefined);
    assert.equal(reply.body.context, undefined);
    assert.equal(reply.body._revoke[0].type, "challenge");
  });

  for (const [name, expires] of [
    ["past", new Date(now - 1).toISOString()],
    ["exact", new Date(now).toISOString()],
    ["invalid", "not-a-date"],
    ["missing", undefined],
  ]) {
    it(`rejects ${name} expiry before persistence or side effects`, async () => {
      const f = fixture({ issue: { expires } });
      const error = await thrownBy(f.request);
      assert.equal(error.info().reason, "expired");
      assert.equal(deps.compare.callCount, 0);
      assert.deepEqual(f.order, []);
    });
  }

  it("records a wrong code before rejecting it", async () => {
    const f = fixture();
    const error = await thrownBy(() => f.request("000000"));
    assert.equal(error.info().reason, "wrong");
    assert.deepEqual(f.order, ["fail"]);
    assert.equal(f.events("core.challenge")[1].headers.number, 1);
  });

  it("stops accepting answers after five wrong codes, even the right one", async () => {
    const f = fixture();
    for (let i = 0; i < 5; i++)
      assert.equal((await thrownBy(() => f.request("000000"))).info().reason, "wrong");
    const compared = deps.compare.callCount;

    const error = await thrownBy(f.request);

    assert.equal(error.info().reason, "attempts");
    assert.equal(deps.compare.callCount, compared);
    assert.deepEqual(f.order, Array(5).fill("fail"));
  });

  it("accepts the right code after four wrong ones", async () => {
    const f = fixture();
    for (let i = 0; i < 4; i++) await thrownBy(() => f.request("000000"));

    const reply = await f.request();

    assert.equal(reply.status, 202);
    assert.equal(f.answer().headers.number, 5);
    assert.equal(f.answer().payload.answerNumber, 5);
    assert.equal(f.kept.get(`${f.answer().hash} complete`)[0].headers.number, 6);
  });

  it("tells only one of several concurrent wrong guesses that it was wrong", async () => {
    const f = fixture();
    const results = await Promise.allSettled([
      f.request("000000"),
      f.request("000000"),
      f.request("000000"),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 0);
    assert.equal(results.filter((r) => r.reason.statusCode === 412).length, 2);
    assert.equal(
      results.find((r) => r.reason.statusCode !== 412).reason.info().reason,
      "wrong"
    );
    assert.deepEqual(f.order, ["fail"]);
  });

  it("does not say whether a code is right when nothing can be written", async () => {
    for (const sent of [code, "000000"]) {
      const f = fixture();
      f.fail.step = "answer";
      f.fail.error = new Error("Persistence failed.");
      assert.equal(await thrownBy(() => f.request(sent)), f.fail.error);
      assert.deepEqual(f.order, []);
    }
  });
});
