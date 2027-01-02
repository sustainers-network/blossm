// A group's principals and a challenge's answers, in sequences that
// fast-check draws and shrinks, each against a model of a few plain fields.
// stress_invariants.test.mjs runs many of one change at one moment under its
// seeds. This draws which changes are made, by whom and to whom, one after
// another, with the roles of each delivered late and in any order: and which
// codes a challenge is sent, and which places on a count are held, counted
// and given back.
//
// The commands and the stores' handlers are the real ones, on
// tools/runtime.mjs, which models the database. A hash is the text it was
// made from with a mark, and a token a fixed text: what is under test is what
// is counted and who is let in, not bcrypt or a key. The seeds are fixed:
// every run of this file draws the same.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import * as fc from "fast-check";
import runtime from "../runtime.mjs";
import { prng, shuffled, violations } from "../stress/invariants.mjs";
import issuing from "../../services/core/domains/challenge/commands/issue/deps.js";
import answering from "../../services/core/domains/challenge/commands/answer/deps.js";
import counting from "../../services/core/domains/challenge/commands/requests/deps.js";

const code = "some-mailed-code";
const hash = async (text) => `hashed:${text}`;
const stubbed = [];
const stub = (deps, fakes) => {
  stubbed.push([deps, Object.fromEntries(Object.keys(fakes).map((key) => [key, deps[key]]))]);
  Object.assign(deps, fakes);
};
stub(issuing, {
  signer: async () => ({}),
  createJwt: async () => "some-challenge-token",
  secret: async () => "some-secret",
  hmacCreate: async ({ message }) => `hmac:${message}`,
  encrypt: async ({ message }) => Buffer.from(message).toString("base64"),
  randomIntOfLength: () => code,
  hash,
});
stub(answering, { hash, compare: async (text, hashed) => hashed == `hashed:${text}` });
// A place that waits for one to come free looks again at once, as many times
// as it does when deployed.
stub(counting, { pause: async () => {} });
after(() => stubbed.forEach(([deps, real]) => Object.assign(deps, real)));

const network = "local.network";
const core = "services/core/domains";
const session = { root: "some-session-root", service: "core", network };
const context = { session, network };
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };

const r = await runtime({
  network,
  stores: ["group", "principal", "challenge"].map(
    (domain) => `${core}/${domain}/event_store`
  ),
  commands: [
    `${core}/group/commands/change_principals`,
    `${core}/group/commands/apply_principal`,
    `${core}/challenge/commands/issue`,
    `${core}/challenge/commands/answer`,
    `${core}/challenge/commands/requests`,
  ],
});
const turn = () => new Promise(setImmediate);
// What a reply says: its status, or the reason it was refused for.
const said = ({ statusCode, error }) => {
  if (error && !statusCode) throw error;
  return (error && error.toJSON?.().info?.reason) || statusCode;
};
const events = (name, ...actions) =>
  r
    .store(name)
    .events()
    .filter(({ headers }) => !actions.length || actions.includes(headers.action));
// Every notice answered, and no store holding anything twice or out of order.
const settled = async () => {
  for (const { statusCode } of await r.settled()) assert.equal(statusCode, 204);
  for (const name of ["core.group", "core.principal", "core.challenge"])
    assert.deepEqual(violations(events(name)), [], `in ${name}`);
};
// What a run that failed left waiting is let go, and the stores are put back
// as they were seeded, so a failure is shrunk from the same start.
const reset = async (seeded) => {
  r.holdSteps();
  await r.deliverSteps();
  await turn();
  await r.settled();
  r.restore(seeded);
};

// A group with two admins, a member and someone who is not in it, made by
// the command that owns who is in a group.
const group = "some-group-root";
const names = ["a", "b", "c", "d"];
const person = (name) => ({ root: `some-${name}-root`, service: "core", network });
const ROLES = ["GroupMember", "GroupAdmin"];
const exact = (roles) => ROLES.filter((id) => roles.includes(id));
const made = await r.request("change-principals.group.core", {
  root: group,
  options: {
    operation: "set",
    network,
    principals: [
      { ...person("a"), roles: ROLES },
      { ...person("b"), roles: ROLES },
      { ...person("c"), roles: ["GroupMember"] },
    ],
  },
});
assert.equal(made.statusCode, 202);
await settled();
const seeded = r.committedState();

// The step that writes a record's roles to its principal. Held, a change's
// roles reach the principal when the run says, and the change is answered
// only then.
const roles = ({ step }) => step == "principal-roles";

// What the group's own store says: its list of admins, and what its last
// record of each person says they hold.
const listed = async () =>
  [...((await r.store("core.group").aggregate(group)).state.admins || [])].sort();
const recorded = (name) =>
  events("core.group", "set-principal-roles")
    .filter(({ payload }) => payload.principal.root == person(name).root)
    .at(-1);
// What someone holds in the group as their own store has it.
const holds = async (name) =>
  exact(
    ((await r.store("core.principal").aggregate(person(name).root))?.state.roles || [])
      .filter(({ subject }) => subject.root == group && subject.domain == "group")
      .map(({ id }) => id)
  );

// The model is what each person holds. What is asked of the group, and what
// each way of asking leaves its target with.
const changes = {
  add: (held) => ({ operation: "add", roles: ["GroupMember"], next: exact([...held, "GroupMember"]) }),
  promote: () => ({ operation: "add", roles: ["GroupAdmin"], next: ROLES }),
  demote: (held) => ({
    operation: "remove",
    roles: ["GroupAdmin"],
    next: held.filter((id) => id != "GroupAdmin"),
  }),
  remove: () => ({ operation: "remove", next: [] }),
};
const admin = (m, name) => m.roles[name].includes("GroupAdmin");

// The group's store agrees with the model at once, whatever waits on its way
// to a principal: its admins are the model's, there is one at least, and its
// last record of each person is what the model says they hold.
const kept = async (m) => {
  const admins = names.filter((name) => admin(m, name)).map((name) => person(name).root);
  assert.deepEqual(await listed(), admins.sort());
  assert.ok(admins.length >= 1, "the group has no admin");
  for (const name of names)
    assert.deepEqual(recorded(name)?.payload.roles ?? [], m.roles[name], `the record of ${name}`);
};

const change = (by, kind, target) => ({
  check: () => true,
  run: async (m) => {
    const held = m.roles[target];
    const { operation, roles, next } = changes[kind](held);
    // An admin adds and removes anyone but themselves. A member only leaves.
    const refused =
      operation == "add"
        ? !admin(m, by)
        : admin(m, by)
        ? by == target
        : !m.roles[by].length || by != target;
    const reply = r.request("change-principals.group.core", {
      root: group,
      options: { operation, principals: [{ ...person(target), ...(roles && { roles }) }] },
      context: { ...context, principal: person(by) },
    });
    // Answered once its roles are delivered: 202 when it wrote a record, and
    // that or 204 when the record said so already.
    m.replies.push({
      reply,
      expected: refused ? [403] : next.join() == held.join() ? [202, 204] : [202],
      asked: `${by} ${kind} ${target}`,
    });
    if (!refused) m.roles[target] = next;
    if (refused && admin(m, by)) m.met.add("an admin was refused leaving");
    await turn();
    await turn();
    await kept(m);
  },
  toString: () => `change(${by},${kind},${target})`,
});
// The order `pick` gives the records whose roles wait, each named by its
// event's hash. Noted when it writes a later record of someone before an
// earlier one: the order a principal has to see through.
const ordered = (m, pick) => (operations) => {
  const order = pick(operations);
  const records = order.map((hash) =>
    events("core.group", "set-principal-roles").find((event) => event.hash == hash)
  );
  const late = (later, at) =>
    records
      .slice(at + 1)
      .some(
        ({ payload }) =>
          payload.principal.root == later.payload.principal.root &&
          payload.revision < later.payload.revision
      );
  if (records.some(late)) m.met.add("a later record's roles were written before an earlier one's");
  return order;
};
// Some of the roles that wait are written to their principals, in an order
// of their own.
const deliver = (seed, most) => ({
  check: () => true,
  run: async (m) => {
    await r.deliverSteps(
      ordered(m, (operations) =>
        shuffled(prng(seed))(operations).slice(0, Math.max(1, most % (operations.length + 1)))
      )
    );
    await turn();
    await kept(m);
  },
  toString: () => `deliver(${seed},${most})`,
});

const met = new Set();
// Most changes are an admin's, so that most are written, and there are three
// changes drawn for each delivery, so that several wait at once.
const changed = fc
  .tuple(
    fc.constantFrom("a", "a", "b", "b", "c", "d"),
    fc.constantFrom(...Object.keys(changes)),
    fc.constantFrom(...names)
  )
  .map((args) => change(...args));
const delivered = fc.tuple(fc.nat(), fc.nat({ max: 3 })).map((args) => deliver(...args));

test("any changes to who is in a group, by anyone, with their roles delivered late and in any order: the group always has an admin, and once all are delivered everyone holds what the group's last record of them says", async () => {
  await fc.assert(
    fc.property(
      fc.commands([changed, changed, changed, delivered], {
        size: "medium",
        maxCommands: 16,
      }),
      fc.nat(),
      async (commands, seed) => {
        await reset(seeded);
        r.holdSteps(roles);
        const m = {
          roles: { a: ROLES, b: ROLES, c: ["GroupMember"], d: [] },
          replies: [],
          met,
        };
        await fc.asyncModelRun(() => ({ model: m, real: r }), commands);

        // Everything that still waits is delivered, in an order of its own.
        while (r.stepsWaiting()) {
          await r.deliverSteps(ordered(m, shuffled(prng(seed))));
          await turn();
        }
        for (const { reply, expected, asked } of m.replies)
          assert.ok(
            expected.includes((await reply).statusCode),
            `${asked} was answered ${(await reply).statusCode}`
          );
        await settled();
        await kept(m);
        const holders = [];
        for (const name of names) {
          assert.deepEqual(await holds(name), m.roles[name], `the roles of ${name}`);
          const record = recorded(name);
          if (!record) continue;
          const { state } = await r.store("core.group").aggregate(record.headers.root);
          assert.equal(state.applied, state.revision, `the record of ${name} is not written`);
          if (state.roles.includes("GroupAdmin")) holders.push(person(name).root);
        }
        assert.deepEqual(holders.sort(), await listed());
      }
    ),
    { seed: 4, numRuns: 150 }
  );
  assert.deepEqual(
    [
      "an admin was refused leaving",
      "a later record's roles were written before an earlier one's",
    ].filter(
      (what) => !met.has(what)
    ),
    [],
    "the runs no longer meet"
  );
});

// The clock is the one thing a run can't move, so a deadline is moved
// instead: a challenge runs out by an event that dates its expiry back.
const past = new Date(Date.now() - 1000).toISOString();
const challenges = r.store("core.challenge");
const callers = [undefined, "ab".repeat(32)];
const MOST = 5;

// The model: each challenge's wrong codes, pickups, whether it is answered
// and whether it ran out; how many codes each count of requests holds; and
// each place taken on a count of passwords: `held`, `counted` or `gone`.
const issue = (email, caller) => ({
  check: () => true,
  run: async (m) => {
    // One caller's requests for one address, and everyone's for it. With no
    // caller named there is the one count, held to the tight limit.
    const counts = [
      ...(caller ? [[`${email} from ${caller}`, MOST]] : []),
      [email, caller ? 20 : MOST],
    ];
    const full = counts.some(([key, most]) => (m.requests[key] || 0) >= most);
    const reply = await r.request("issue.challenge.core", {
      payload: { email },
      context,
      claims,
      callerHmac: caller,
    });
    assert.equal(said(reply), full ? "requests" : 202);
    if (full) return m.met.add("a code was refused for too many requests");
    for (const [key] of counts) m.requests[key] = (m.requests[key] || 0) + 1;
    m.challenges.push({
      ...reply.body.receipt.challenge,
      wrong: 0,
      pickups: 0,
      answered: false,
      lapsed: false,
    });
  },
  toString: () => `issue(${email},${caller && "caller"})`,
});

// One code sent to a challenge, `times` over.
const answer = (at, right, times = 1) => ({
  check: (m) => m.challenges.length > 0,
  run: async (m) => {
    for (let sent = 0; sent < times; sent++) await answered(m, at, right);
  },
  toString: () => `answer(${at},${right ? "right" : "wrong"},${times})`,
});
const answered = async (m, at, right) => {
  const c = m.challenges[at % m.challenges.length];
  const expected = c.answered
    ? c.pickups >= MOST
      ? "pickup-attempts"
      : right
      ? 202
      : "wrong"
    : c.lapsed
    ? "expired"
    : c.wrong >= MOST
    ? "attempts"
    : right
    ? 202
    : "wrong";
  const reply = await r.request("answer.challenge.core", {
    payload: { code: right ? code : "some-other-code" },
    context: { ...context, challenge: { root: c.root, service: c.service, network } },
    claims,
  });
  assert.equal(said(reply), expected);
  if (c.answered && c.pickups < MOST) c.pickups++;
  else if (expected == "wrong") c.wrong++;
  else if (expected == 202) c.answered = true;
  if (right && expected == "attempts") m.met.add("the right code was refused after five wrong ones");
  if (right && expected == "expired") m.met.add("the right code was refused once it ran out");
  if (expected == "pickup-attempts") m.met.add("a sixth pickup was refused");
};

const lapse = (at) => ({
  check: (m) => m.challenges.length > 0 && !m.challenges[at % m.challenges.length].lapsed,
  run: async (m) => {
    const c = m.challenges[at % m.challenges.length];
    await challenges.seed([{ root: c.root, action: "issue", payload: { expires: past } }]);
    c.lapsed = true;
  },
  toString: () => `lapse(${at})`,
});

const reserve = (caller) => ({
  check: () => true,
  run: async (m) => {
    const taken = m.places.filter(
      (place) => place.caller == caller && place.state != "gone"
    ).length;
    const reply = await r.request("requests.challenge.core", {
      options: { operation: "reserve", kind: "password", identity: "some-account-root" },
      context,
      callerHmac: caller,
    });
    assert.equal(said(reply), taken >= MOST ? "requests" : 200);
    if (taken >= MOST) return m.met.add("a place was refused on a full count");
    m.places.push({ ...reply.body.reservation, caller, state: "held" });
  },
  toString: () => `reserve(${caller && "caller"})`,
});
// A place is counted, its password found wrong, or given back, found right.
const settle = (at, operation) => ({
  check: (m) => m.places.length > 0,
  run: async (m) => {
    const place = m.places[at % m.places.length];
    const reply = await r.request("requests.challenge.core", {
      options: { operation, reservation: { root: place.root, requestId: place.requestId } },
      context,
    });
    // A place that was given back can't be counted: there is none to count.
    const lost = operation == "commit" && place.state == "gone";
    assert.equal(said(reply), lost ? 500 : 204);
    if (lost) return;
    place.state = operation == "release" ? "gone" : "counted";
  },
  toString: () => `${operation}(${at})`,
});

// The challenge store holds what the model says: no challenge with more than
// five wrong codes or five pickups, an answer only where the model has one,
// and on every count exactly the places the model says are held and counted.
const counted = async (m) => {
  for (const c of m.challenges) {
    const { state } = await challenges.aggregate(c.root);
    assert.deepEqual(
      [state.attempts || 0, state.pickupAttempts || 0, !!state.answered],
      [c.wrong, c.pickups, c.answered]
    );
    assert.ok(c.wrong <= MOST && c.pickups <= MOST);
  }
  for (const root of new Set(m.places.map(({ root }) => root))) {
    const { state } = await challenges.aggregate(root);
    const mine = (which) =>
      m.places
        .filter((place) => place.root == root && place.state == which)
        .map(({ requestId }) => requestId)
        .sort();
    assert.deepEqual(
      (state.reservations || []).map(({ requestId }) => requestId).sort(),
      mine("held"),
      "the places held"
    );
    assert.deepEqual([...(state.requestIds || [])].sort(), mine("counted"), "the places counted");
    assert.ok(mine("held").length + mine("counted").length <= MOST);
  }
};
const checked = (command) => ({
  ...command,
  run: async (m) => {
    await command.run(m);
    await counted(m);
  },
});

const at = fc.nat({ max: 5 });
const caller = fc.constantFrom(...callers);
const email = fc.constantFrom("one@some.email", "one@some.email", "two@some.email");
const several = fc.integer({ min: 1, max: 6 });

test("any codes asked for and answered, right and wrong, and any places held, counted and given back: no challenge takes a sixth wrong code or a sixth pickup or is answered after it ran out, and no place stays held", async () => {
  await fc.assert(
    fc.property(
      fc.commands(
        [
          fc.tuple(email, caller).map((args) => issue(...args)),
          fc.tuple(at, fc.boolean()).map((args) => answer(...args)),
          // Wrong codes come several at a time, so that the fifth is reached.
          fc.tuple(at, fc.constant(false), several).map((args) => answer(...args)),
          at.map(lapse),
          caller.map(reserve),
          caller.map(reserve),
          fc.tuple(at, fc.constantFrom("commit", "release")).map((args) => settle(...args)),
        ].map((arbitrary) => arbitrary.map(checked)),
        { size: "large", maxCommands: 40 }
      ),
      async (commands) => {
        await reset(seeded);
        const m = { challenges: [], requests: {}, places: [], met };
        await fc.asyncModelRun(() => ({ model: m, real: r }), commands);

        // Every place still held is counted or given back, turn about, and
        // then none is held anywhere.
        for (const [index, place] of m.places.entries())
          if (place.state == "held")
            await checked(settle(index, index % 2 ? "commit" : "release")).run(m);
        for (const root of new Set(m.places.map(({ root }) => root)))
          assert.deepEqual((await challenges.aggregate(root)).state.reservations, []);
        await settled();
      }
    ),
    { seed: 4, numRuns: 100 }
  );
  assert.deepEqual(
    [
      "a code was refused for too many requests",
      "the right code was refused after five wrong ones",
      "the right code was refused once it ran out",
      "a sixth pickup was refused",
      "a place was refused on a full count",
    ].filter((what) => !met.has(what)),
    [],
    "the runs no longer meet"
  );
});

test("a challenge that has taken some wrong codes is sent more, right and wrong, at one moment, its reads and writes in every order the scheduler draws: five wrong codes at most are counted, one answer at most is written, and none after the fifth", { timeout: 30000 }, async () => {
  await fc.assert(
    fc.property(
      fc.scheduler(),
      fc.nat({ max: MOST }),
      fc.array(fc.boolean(), { minLength: 2, maxLength: 6 }),
      async (scheduler, before, racing) => {
        await reset(seeded);
        const m = { challenges: [], requests: {}, places: [], met };
        await issue("one@some.email").run(m);
        for (let wrong = 0; wrong < before; wrong++) await answer(0, false).run(m);
        const [{ root, service }] = m.challenges;

        for (const point of ["aggregate", "transaction"])
          challenges.before[point] = () =>
            scheduler.schedule(Promise.resolve(), `challenge ${point}`);
        let replies;
        try {
          replies = await scheduler.waitFor(
            Promise.all(
              racing.map((right) =>
                r.request("answer.challenge.core", {
                  payload: { code: right ? code : "some-other-code" },
                  context: { ...context, challenge: { root, service, network } },
                  claims,
                })
              )
            )
          );
          // The answer's notice does its work again, and is let through too.
          while (scheduler.count()) await scheduler.waitIdle();
        } finally {
          for (const point of ["aggregate", "transaction"]) delete challenges.before[point];
        }
        await settled();

        const log = events("core.challenge")
          .filter(({ headers }) => headers.root == root)
          .map(({ headers }) => headers.action);
        const answers = log.filter((action) => action == "answer").length;
        const wrong = log.filter((action) => action == "fail").length;
        assert.ok(wrong <= MOST, `${wrong} wrong codes were counted`);
        assert.ok(answers <= 1, `${answers} answers were written`);
        assert.ok(log.filter((action) => action == "pickup").length <= MOST);
        if (answers) {
          const until = log.slice(0, log.indexOf("answer"));
          assert.ok(until.filter((action) => action == "fail").length < MOST);
          assert.ok(!log.slice(until.length).includes("fail"), "a wrong code was counted after the answer");
        }
        for (const [index, reply] of replies.entries()) {
          const heard = said(reply);
          // A wrong code is never let in. A right one is, or is refused for
          // the wrong codes before it, or lost its number three times.
          assert.ok(
            [racing[index] ? 202 : "wrong", 412, "attempts", "pickup-attempts"].includes(heard),
            `a ${racing[index] ? "right" : "wrong"} code was answered ${heard}`
          );
          if (heard == 202) assert.equal(answers, 1);
          if (heard == 412) met.add("an answer lost its number in a race");
        }
      }
    ),
    { seed: 4, numRuns: 100 }
  );
  assert.ok(met.has("an answer lost its number in a race"));
});
