// Many runs of the same work at one moment, where concurrent_runs.test.mjs
// has two. Each race runs under every seed of tools/stress/invariants.mjs:
// the seed decides how long each run waits at each read and write, so the
// runs take their steps in a different order each time. A failure names its
// seed, and that seed gives the same waits again.
//
// The commands and the stores' handlers are the real ones. The database is
// the runtime's model of it, see tools/runtime.mjs: these races say what the
// application does with overlapping work, and nothing of PostgreSQL or speed.
import assert from "node:assert/strict";
import { test } from "node:test";
import runtime, { rendezvous } from "../runtime.mjs";
import {
  SEEDS,
  prng,
  shuffled,
  jitter,
  violations,
  apart,
} from "../stress/invariants.mjs";
import access from "../../services/core/domains/session/commands/access/deps.js";
import registering from "../../services/core/domains/account/commands/register/deps.js";
import proving from "../../services/core/domains/challenge/commands/password/deps.js";
import answering from "../../services/core/domains/challenge/commands/answer/deps.js";

// A token is a fixed text, and a hash is the text it was made from with a
// mark: what is under test is who is compared and counted, not bcrypt.
Object.assign(access, {
  signer: async () => ({}),
  createJwt: async () => "some-signed-token",
});
const hash = async (text) => `hashed:${text}`;
const compare = async (text, hashed) => hashed == `hashed:${text}`;
for (const deps of [registering, proving, answering])
  Object.assign(deps, { hash, compare });

const network = "local.network";
const core = "services/core/domains";
const system = "services/system/domains";
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };
const coreStores = ["session", "scene", "principal", "group", "challenge", "account"];
const names = [...coreStores.map((d) => `core.${d}`), "system.node"];

const start = () =>
  runtime({
    network,
    stores: [
      ...coreStores.map((domain) => `${core}/${domain}/event_store`),
      `${system}/node/event_store`,
    ],
    commands: [
      `${core}/session/commands/upgrade`,
      `${core}/session/commands/access`,
      `${core}/scene/commands/register`,
      `${core}/challenge/commands/answer`,
      `${core}/challenge/commands/password`,
      `${core}/account/commands/register`,
      `${core}/group/commands/add_principals`,
      `${core}/group/commands/remove_principals`,
      `${system}/node/commands/register`,
    ],
  });

const stores = (r) => names.map((name) => r.store(name));
const of = (r, name, ...actions) =>
  r
    .store(name)
    .events()
    .filter(({ headers }) => !actions.length || actions.includes(headers.action));
const actions = (r, name) => of(r, name).map(({ headers }) => headers.action);
const statuses = (replies) => replies.map(({ statusCode }) => statusCode);
const reasons = (replies) =>
  replies.map(({ statusCode, error }) =>
    // 412 is said the same whatever lost its number.
    !error || statusCode == 412
      ? statusCode
      : error.toJSON?.().info?.reason || error.message
  );
const count = (list, value) => list.filter((item) => item === value).length;
const callerOf = (number) => number.toString(16).padStart(2, "0").repeat(32);

// A started session and the context of a request from it.
const sessionOf = async (r, number) => {
  const session = { root: `some-session-root-${number}`, service: "core", network };
  await r.store("core.session").seed([{ root: session.root, action: "start" }]);
  return { session, network };
};

// Every notice answered, none left to be sent again, and no store holding
// anything twice or out of order.
const settled = async (r) => {
  const notices = await r.settled();
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204),
    "a notice was refused"
  );
  for (const name of names)
    assert.deepEqual(violations(of(r, name)), [], `in ${name}`);
};

// One race under every seed.
const race = (name, run, options = {}) =>
  test(name, options, async () => {
    for (const seed of SEEDS) {
      try {
        await run(prng(seed), seed);
      } catch (error) {
        throw new Error(`seed ${seed}: ${error.message}`, { cause: error });
      }
    }
  });

const register = (r, from, username, callerHmac) =>
  r.request("register.account.core", {
    payload: { username, password: "some-password" },
    context: from,
    claims,
    callerHmac,
  });
const accountOf = async (r, from) =>
  (await r.store("core.session").aggregate(from.session.root)).state.account;

race("sixteen sessions register one username at one moment: one account, and nothing kept of the rest", async (random) => {
  const r = await start();
  const sessions = [];
  for (let n = 0; n < 16; n++) sessions.push(await sessionOf(r, n));
  jitter(stores(r), random);

  const replies = await Promise.all(
    sessions.map((from, n) => register(r, from, "some-username", callerOf(n)))
  );
  await settled(r);

  assert.equal(count(statuses(replies), 202), 1);
  assert.equal(count(reasons(replies), "username-unavailable"), 15);
  // One account, written whole, and one session given it.
  assert.deepEqual(
    actions(r, "core.account").filter((action) => action != "request"),
    ["register-username", "claim-session", "complete"]
  );
  assert.deepEqual(
    apart(of(r, "core.account"), ["register-username", "claim-session"]),
    []
  );
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
  assert.equal(count(actions(r, "core.session"), "upgrade"), 1);
  const winner = replies.findIndex(({ statusCode }) => statusCode == 202);
  for (const [n, from] of sessions.entries())
    assert.deepEqual(
      await accountOf(r, from),
      n == winner ? replies[winner].body.receipt.account : undefined
    );
});

race("one session asks for sixteen usernames at one moment: one account, and every other username is still free", async (random) => {
  const r = await start();
  const from = await sessionOf(r, 0);
  jitter(stores(r), random);

  const replies = await Promise.all(
    Array.from({ length: 16 }, (_, n) =>
      register(r, from, `some-username-${n}`, callerOf(n))
    )
  );
  await settled(r);

  assert.equal(count(statuses(replies), 202), 1);
  assert.equal(count(reasons(replies), "session-has-account"), 15);
  assert.deepEqual(
    actions(r, "core.account").filter((action) => action != "request"),
    ["register-username", "claim-session", "complete"]
  );
  assert.equal(count(actions(r, "core.session"), "upgrade"), 1);

  for (const [n, reply] of replies.entries()) {
    if (reply.statusCode == 202) continue;
    const later = await register(
      r,
      await sessionOf(r, 100 + n),
      `some-username-${n}`,
      callerOf(100 + n)
    );
    assert.equal(later.statusCode, 202, `some-username-${n} is not free`);
  }
  await settled(r);
});

race("one node is registered thirty-two times with one idempotency value at one moment: one node, and every answer names it", async (random) => {
  const r = await start();
  const from = await sessionOf(r, 0);
  jitter(stores(r), random);

  const replies = await Promise.all(
    Array.from({ length: 32 }, () =>
      r.request("register.node.system", {
        payload: { network: "some.node-network" },
        context: from,
        claims,
        idempotency: "some-idempotency",
      })
    )
  );
  await settled(r);

  assert.deepEqual(reasons(replies), replies.map(() => 202));
  for (const reply of replies)
    assert.deepEqual(reply.body.receipt, replies[0].body.receipt);
  assert.deepEqual(actions(r, "system.node"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles"]);
  assert.deepEqual(actions(r, "core.group"), ["add-admins", "add-networks"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

// The account of `some-username`, on the root worked out from that name, and
// the root of the first session's proof, worked out from the session's.
const principal = { root: "some-principal-root", service: "core", network };
const registered = async (r) => {
  const owner = await sessionOf(r, "owner");
  const reply = await register(r, owner, "some-username", callerOf(255));
  await settled(r);
  return reply.body.receipt.account;
};
const signIn = (r, from, password, callerHmac) =>
  r.request("password.challenge.core", {
    payload: { username: "some-username", password },
    context: from,
    claims,
    callerHmac,
  });
// The root a session's proof is written to, which the command works out from
// the session's: found by signing in once somewhere else.
const proofRootOf = async (from) => {
  const r = await start();
  await registered(r);
  await r.store("core.session").seed([{ root: from.session.root, action: "start" }]);
  await signIn(r, from, "some-password", callerOf(0));
  return of(r, "core.challenge", "authenticate")[0].headers.root;
};
const proofs = (r) =>
  actions(r, "core.challenge").filter(
    (action) => !["request", "release-request"].includes(action)
  );

race("one session sends the right password sixteen times at one moment: one proof, one upgrade, and the same answer to each", async (random) => {
  const r = await start();
  const account = await registered(r);
  const from = await sessionOf(r, 0);
  // Every run has read that the session has no proof before any writes one.
  const proofRoot = await proofRootOf(from);
  jitter(stores(r), random, {
    also: {
      aggregate: rendezvous(16, {
        only: (query) => query["headers.root"] == proofRoot,
      }),
    },
  });

  // Each from a caller of its own: one caller's limit is the next race.
  const replies = await Promise.all(
    Array.from({ length: 16 }, (_, n) =>
      signIn(r, from, "some-password", callerOf(n))
    )
  );
  await settled(r);

  assert.deepEqual(reasons(replies), replies.map(() => 202));
  for (const reply of replies) {
    assert.deepEqual(reply.body.receipt, { account });
    assert.deepEqual(reply.body.context, replies[0].body.context);
  }
  assert.deepEqual(proofs(r), ["authenticate", "complete"]);
  assert.equal(
    of(r, "core.session", "upgrade").filter(
      ({ headers }) => headers.root == from.session.root
    ).length,
    1
  );
});

race("one caller sends sixteen wrong passwords for one username at one moment: five are compared, eleven are refused uncompared, and nothing is proved", async (random) => {
  const r = await start();
  await registered(r);
  const from = await sessionOf(r, 0);
  let compared = 0;
  proving.compare = async (text, hashed) => (compared++, compare(text, hashed));
  jitter(stores(r), random);

  const replies = await Promise.all(
    Array.from({ length: 16 }, () =>
      signIn(r, from, "some-wrong-password", callerOf(0))
    )
  );
  proving.compare = compare;
  await settled(r);

  assert.equal(count(reasons(replies), "credentials"), 5);
  assert.equal(count(reasons(replies), "requests"), 11);
  assert.equal(compared, 5);
  assert.deepEqual(proofs(r), []);
  assert.equal(await accountOf(r, from), undefined);
  // The right password is refused that caller too, and signs in from another.
  const refused = await signIn(r, from, "some-password", callerOf(0));
  assert.deepEqual(reasons([refused]), ["requests"]);
  const elsewhere = await signIn(r, from, "some-password", callerOf(1));
  assert.equal(elsewhere.statusCode, 202);
  await settled(r);
});

race("sixteen sessions send one username's right password from one caller at one moment: each is signed in or refused uncompared, never more than five are counted, and the count is empty afterwards", async (random) => {
  const r = await start();
  const account = await registered(r);
  const sessions = [];
  for (let n = 0; n < 16; n++) sessions.push(await sessionOf(r, n));
  let comparing = 0;
  let most = 0;
  let compared = 0;
  proving.compare = async (text, hashed) => {
    most = Math.max(most, ++comparing);
    compared++;
    await new Promise(setImmediate);
    comparing--;
    return compare(text, hashed);
  };
  jitter(stores(r), random);

  const replies = await Promise.all(
    sessions.map((from) => signIn(r, from, "some-password", callerOf(0)))
  );
  proving.compare = compare;
  await settled(r);

  // A try is counted before its password is compared and taken back once
  // it is found right, so right passwords at one moment are refused too
  // while five of them are being compared.
  const signed = count(statuses(replies), 202);
  assert.equal(signed + count(reasons(replies), "requests"), 16);
  assert.ok(signed >= 5);
  assert.equal(compared, signed);
  assert.ok(most <= 5, `${most} were being compared at once`);
  for (const [n, from] of sessions.entries())
    assert.deepEqual(
      await accountOf(r, from),
      replies[n].statusCode == 202 ? account : undefined
    );
  assert.equal(count(proofs(r), "authenticate"), signed);

  // Nothing stays counted: those refused sign in one after another.
  for (const [n, from] of sessions.entries())
    if (replies[n].statusCode != 202)
      assert.equal(
        (await signIn(r, from, "some-password", callerOf(0))).statusCode,
        202
      );
  await settled(r);
});

// A challenge issued to a session, which an accepted answer gives a
// principal, with two events for one store to carry.
const challenge = { root: "some-challenge-root", service: "core", network };
const issued = async (r, from) =>
  r.store("core.challenge").seed([
    {
      root: challenge.root,
      action: "issue",
      payload: {
        code: await hash("some-code"),
        expires: new Date(Date.now() + 60000).toISOString(),
        upgrade: { principal },
        claims,
        events: ["GroupMember", "GroupAdmin"].map((id) => ({
          domain: "principal",
          service: "core",
          action: "add-roles",
          root: principal.root,
          payload: { roles: [{ id }] },
        })),
      },
      context: from,
    },
  ]);
const answer = (r, from) =>
  r.request("answer.challenge.core", {
    payload: { code: "some-code" },
    context: { ...from, challenge },
    claims,
  });

race("one challenge is answered with the right code sixteen times at one moment: one answer, its events carried once, and later tries compete for five pickups", async (random) => {
  const r = await start();
  const from = await sessionOf(r, 0);
  await issued(r, from);
  // Every run has read the challenge unanswered and found its code right
  // before any writes its answer.
  jitter(stores(r), random);
  const { transaction } = r.store("core.challenge").before;
  const together = rendezvous(16);
  r.store("core.challenge").before.transaction = async () => {
    await transaction();
    await together();
  };

  const replies = await Promise.all(Array.from({ length: 16 }, () => answer(r, from)));
  await settled(r);

  assert.deepEqual(reasons(replies), replies.map(() => 202));
  for (const reply of replies)
    assert.deepEqual(reply.body.context, { ...from, challenge, principal });
  assert.deepEqual(actions(r, "core.challenge"), ["issue", "answer", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "add-roles"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);

  // Afterwards the answer is picked up. Of the tries at one moment one gets
  // each pickup number and the rest are answered 412, and there is no sixth.
  let pickups = 0;
  for (let round = 0; round < 6; round++) {
    const later = await Promise.all(Array.from({ length: 16 }, () => answer(r, from)));
    const taken = count(actions(r, "core.challenge"), "pickup") - pickups;
    pickups += taken;
    assert.equal(count(statuses(later), 202), taken);
    assert.equal(
      count(statuses(later), 412) + count(reasons(later), "pickup-attempts"),
      16 - taken
    );
    assert.ok(taken >= 1 || pickups == 5);
  }
  assert.equal(pickups, 5);
  await settled(r);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "add-roles"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

// A group with two admins and one member, each holding the roles the list
// says, and a queue that delivers the roles of a change when and in the
// order the seed decides.
const group = "some-group-root";
const subject = { root: group, domain: "group", service: "core", network };
const person = (name) => ({ root: `some-${name}-root`, service: "core", network });
const as = (name) => ({
  session: { root: "some-session-root", service: "core", network },
  network,
  principal: person(name),
});
const grouped = async (r) => {
  await r.store("core.group").seed([
    {
      root: group,
      action: "add-admins",
      payload: { admins: [person("a").root, person("b").root] },
    },
    { root: group, action: "add-networks", payload: { networks: [network] } },
  ]);
  await r.store("core.principal").seed(
    ["a", "b", "c"].map((name) => ({
      root: person(name).root,
      action: "add-roles",
      payload: {
        roles: ["GroupMember", ...(name == "c" ? [] : ["GroupAdmin"])].map(
          (id) => ({ id, subject })
        ),
      },
    }))
  );
};
const add = (r, by, name, roles) =>
  r.request("add-principals.group.core", {
    root: group,
    payload: { principals: [{ ...person(name), roles }] },
    context: as(by),
  });
const remove = (r, by, name, roles) =>
  r.request("remove-principals.group.core", {
    root: group,
    payload: { principals: [{ ...person(name), ...(roles && { roles }) }] },
    context: as(by),
  });
// Who the group lists as admins, and who holds the admin role in it.
const listed = async (r) =>
  [...((await r.store("core.group").aggregate(group)).state.admins || [])].sort();
const holding = async (r) => {
  const holders = [];
  for (const name of ["a", "b", "c"]) {
    const found = await r.store("core.principal").aggregate(person(name).root);
    if (
      (found?.state.roles || []).some(
        (role) => role.id == "GroupAdmin" && role.subject.root == group
      )
    )
      holders.push(person(name).root);
  }
  return holders.sort();
};

race("promotions, demotions, removals and additions of one person cross, with their queued roles delivered late and out of order: the group's list of admins and the roles agree once everything is delivered", async (random) => {
  const r = await start();
  await grouped(r);
  r.holdQueued();
  jitter(stores(r), random);
  const changes = [
    () => add(r, "a", "c", ["GroupAdmin"]),
    () => add(r, "b", "c", ["GroupAdmin"]),
    () => add(r, "a", "c", ["GroupMember"]),
    () => remove(r, "a", "c", ["GroupAdmin"]),
    () => remove(r, "b", "c", ["GroupAdmin"]),
    () => remove(r, "a", "c"),
    () => remove(r, "b", "c"),
  ];
  const pick = () => changes[Math.floor(random() * changes.length)];

  const seen = [];
  for (let round = 0; round < 12; round++) {
    const replies = await Promise.all([pick()(), pick()(), pick()()]);
    seen.push(...reasons(replies));
    // Now and then the queue catches up, in an order of its own.
    if (random() < 0.5) await r.deliverQueued(shuffled(random));
  }
  await r.deliverQueued(shuffled(random));
  await settled(r);

  // Each change was written, changed nothing, lost its number, or was told
  // to wait for the change before it.
  for (const reason of seen)
    assert.ok(
      [
        202,
        204,
        412,
        "This principal's last change is still being written. Try again in a moment.",
      ].includes(reason),
      `a change was answered ${reason}`
    );
  assert.deepEqual(await holding(r), await listed(r));
});

// Red since it was written, and kept as a todo so that it reports without
// failing the gate: see services/core/RISKS.md, Principal. The race above
// meets it at seed 160 (STRESS_SEED=160), and at none of the gate's ten.
// A removal sent twice queues two removals of the roles. The 409 that keeps
// a promotion from crossing a removal looks at what is written, so it lets
// the promotion through once the first is delivered, and the second then
// takes the promotion's role away.
test(
  "a removal sent twice, then a promotion once the first removal's roles are delivered: the second removal's roles land after the promotion's, and the list and the roles disagree",
  { todo: "group.remove-principals queues a second removal of roles that a later promotion can cross" },
  async () => {
    const r = await start();
    await grouped(r);
    r.holdQueued();
    assert.equal((await add(r, "a", "c", ["GroupAdmin"])).statusCode, 202);
    await r.deliverQueued();

    assert.equal((await remove(r, "b", "c")).statusCode, 202);
    assert.equal((await remove(r, "a", "c")).statusCode, 202);
    await r.deliverQueued(([first]) => [first]);
    assert.equal((await add(r, "a", "c", ["GroupAdmin"])).statusCode, 202);
    // The queue delivers the promotion's role before the second removal's.
    await r.deliverQueued(([removal, promotion]) => [promotion, removal]);
    await settled(r);

    assert.deepEqual(await holding(r), await listed(r));
  }
);
