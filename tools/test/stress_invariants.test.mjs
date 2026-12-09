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
import counting from "../../services/core/domains/challenge/commands/requests/deps.js";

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
// A password that waits for a place on its caller's count looks again after
// a turn of the timers, not a quarter of a second: as many times as it does
// when deployed.
counting.pause = () => new Promise((resolve) => setTimeout(resolve, 1));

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
      `${core}/challenge/commands/requests`,
      `${core}/challenge/commands/password`,
      `${core}/account/commands/register`,
      `${core}/group/commands/add_principals`,
      `${core}/group/commands/remove_principals`,
      `${core}/group/commands/change_principals`,
      `${core}/group/commands/apply_principal`,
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
  // One group, made once, with one record of its founder, written to the
  // founder once.
  assert.deepEqual(actions(r, "core.principal"), ["set-group-roles"]);
  assert.deepEqual(actions(r, "core.group"), [
    "set-principal-roles",
    "set-admins",
    "add-networks",
    "complete-principal-roles",
  ]);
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
    (action) => !action.endsWith("request")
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

// A caller's count for `some-username`: the wrong tries it holds and the
// places held on it by passwords being compared. The first place a race
// holds is on that count.
const counted = async (r) => {
  const [{ headers }] = of(r, "core.challenge", "reserve-request");
  const { requests = [], reservations = [] } = (
    await r.store("core.challenge").aggregate(headers.root)
  ).state;
  return { requests, reservations };
};
const nothing = { requests: [], reservations: [] };

// Passwords compared one turn of the event loop at a time, counted, with
// the most that were being compared at once.
const comparing = () => {
  const seen = { now: 0, most: 0, compared: 0 };
  proving.compare = async (text, hashed) => {
    seen.most = Math.max(seen.most, ++seen.now);
    seen.compared++;
    await new Promise(setImmediate);
    seen.now--;
    return compare(text, hashed);
  };
  return seen;
};

race("sixteen sessions send one username's right password from one caller at one moment: every one is signed in, never more than five are compared at once, and nothing stays counted or held", async (random) => {
  const r = await start();
  const account = await registered(r);
  const sessions = [];
  for (let n = 0; n < 16; n++) sessions.push(await sessionOf(r, n));
  const seen = comparing();
  jitter(stores(r), random);

  const replies = await Promise.all(
    sessions.map((from) => signIn(r, from, "some-password", callerOf(0)))
  );
  proving.compare = compare;
  await settled(r);

  // A password holds a place before it is compared and gives it back once
  // it is found right. The sixth waits for a place while five are being
  // compared, so right passwords at one moment go through five at a time
  // and none is refused.
  assert.deepEqual(reasons(replies), replies.map(() => 202));
  assert.equal(seen.compared, 16);
  assert.ok(seen.most <= 5, `${seen.most} were being compared at once`);
  for (const from of sessions) assert.deepEqual(await accountOf(r, from), account);
  assert.equal(count(proofs(r), "authenticate"), 16);
  assert.equal(of(r, "core.challenge", "release-request").length, 16);
  assert.deepEqual(of(r, "core.challenge", "commit-request"), []);
  assert.deepEqual(await counted(r), nothing);
});

test("two sessions send one username's right password from one caller at one moment: both sign in, and nothing stays counted", async () => {
  const r = await start();
  await registered(r);
  const sessions = [await sessionOf(r, 0), await sessionOf(r, 1)];
  const roots = await Promise.all(sessions.map(proofRootOf));
  // Each reads its proof once its place is held and before its password
  // is compared: both are held there, so each gives its place back at a
  // number the other's writes have moved.
  r.store("core.challenge").before.aggregate = rendezvous(2, {
    only: (query) => roots.includes(query["headers.root"]),
  });

  const replies = await Promise.all(
    sessions.map((from) => signIn(r, from, "some-password", callerOf(0)))
  );
  await settled(r);

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(await counted(r), nothing);
});

race("sixteen sessions send right and wrong passwords, picked by the seed, from one caller at one moment: never more than five are compared at once or found wrong in all, each wrong one stays counted, and nothing stays held", async (random) => {
  const r = await start();
  const account = await registered(r);
  const sessions = [];
  for (let n = 0; n < 16; n++) sessions.push(await sessionOf(r, n));
  const right = sessions.map(() => random() < 0.75);
  const seen = comparing();
  jitter(stores(r), random);

  const replies = await Promise.all(
    sessions.map((from, n) =>
      signIn(r, from, right[n] ? "some-password" : "some-wrong-password", callerOf(0))
    )
  );
  proving.compare = compare;
  await settled(r);

  const wrong = count(reasons(replies), "credentials");
  const refused = count(reasons(replies), "requests");
  const signed = count(statuses(replies), 202);
  assert.equal(signed + wrong + refused, 16);
  assert.equal(seen.compared, signed + wrong);
  assert.ok(seen.most <= 5, `${seen.most} were being compared at once`);
  assert.ok(wrong <= 5, `${wrong} wrong passwords were compared`);
  // Nobody is refused while fewer than five wrong ones are counted.
  if (refused) assert.equal(wrong, 5);
  for (const [n, reply] of replies.entries()) {
    if (reply.statusCode == 202) assert.ok(right[n]);
    if (reasons([reply])[0] == "credentials") assert.ok(!right[n]);
    assert.deepEqual(
      await accountOf(r, sessions[n]),
      reply.statusCode == 202 ? account : undefined
    );
  }
  const left = await counted(r);
  assert.equal(left.requests.length, wrong);
  assert.deepEqual(left.reservations, []);
});

race("five comparisons from one caller never finish, and eleven more passwords arrive: none of them is compared, each ends refused, and the next is compared only once the five have left the window", async (random) => {
  const r = await start();
  const account = await registered(r);
  const sessions = [];
  for (let n = 0; n < 17; n++) sessions.push(await sessionOf(r, n));
  let compared = 0;
  let abandoned;
  const all = new Promise((resolve) => (abandoned = resolve));
  // The first five that are compared are never answered, as when the
  // instance comparing them is lost. Their requests never end.
  proving.compare = (text, hashed) =>
    ++compared > 5
      ? compare(text, hashed)
      : (compared == 5 && abandoned(), new Promise(() => {}));
  jitter(stores(r), random);

  for (const from of sessions.slice(0, 5))
    signIn(r, from, random() < 0.5 ? "some-password" : "some-wrong-password", callerOf(0));
  await all;
  const replies = await Promise.all(
    sessions
      .slice(5, 16)
      .map((from) =>
        signIn(r, from, random() < 0.5 ? "some-password" : "some-wrong-password", callerOf(0))
      )
  );

  // Each waited for a place, was given none and compared nothing.
  assert.deepEqual(reasons(replies), replies.map(() => "requests"));
  assert.equal(compared, 5);
  assert.deepEqual(proofs(r), []);
  const held = await counted(r);
  assert.equal(held.reservations.length, 5);
  assert.deepEqual(held.requests, []);
  // Another caller is compared meanwhile.
  assert.equal(
    (await signIn(r, sessions[5], "some-password", callerOf(1))).statusCode,
    202
  );
  assert.equal(compared, 6);

  // The five leave the window fifteen minutes after they were held, and
  // only then is the caller's next password compared.
  const now = Date.now;
  try {
    Date.now = () => now() + 15 * 60 * 1000 - 5000;
    assert.deepEqual(
      reasons([await signIn(r, sessions[16], "some-password", callerOf(0))]),
      ["requests"]
    );
    assert.equal(compared, 6);
    Date.now = () => now() + 15 * 60 * 1000;
    const reply = await signIn(r, sessions[16], "some-password", callerOf(0));
    assert.equal(reply.statusCode, 202);
    assert.equal(compared, 7);
  } finally {
    Date.now = now;
    proving.compare = compare;
  }
  await settled(r);
  assert.deepEqual(await accountOf(r, sessions[16]), account);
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

  // Afterwards the answer is picked up. Sixteen tries at one moment have all
  // read the same number before any writes its pickup: one gets it and has
  // its code compared, and the other fifteen are answered 412. After five
  // pickups every try is refused before anything is written.
  for (let round = 1; round <= 5; round++) {
    const barrier = rendezvous(16);
    r.store("core.challenge").before.transaction = async () => {
      await transaction();
      await barrier();
    };
    const later = await Promise.all(Array.from({ length: 16 }, () => answer(r, from)));
    assert.equal(count(statuses(later), 202), 1, `round ${round}`);
    assert.equal(count(statuses(later), 412), 15, `round ${round}`);
    assert.equal(count(actions(r, "core.challenge"), "pickup"), round);
  }
  r.store("core.challenge").before.transaction = transaction;
  const refused = await Promise.all(Array.from({ length: 16 }, () => answer(r, from)));
  assert.deepEqual(reasons(refused), refused.map(() => "pickup-attempts"));
  assert.equal(count(actions(r, "core.challenge"), "pickup"), 5);
  await settled(r);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "add-roles"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

// A group with two admins and one member, made by the command that owns who
// is in a group, so that each has a record of what they hold and holds it.
const group = "some-group-root";
const person = (name) => ({ root: `some-${name}-root`, service: "core", network });
const as = (name) => ({
  session: { root: "some-session-root", service: "core", network },
  network,
  principal: person(name),
});
const grouped = async (r) => {
  const made = await r.request("change-principals.group.core", {
    root: group,
    options: {
      operation: "set",
      network,
      principals: ["a", "b", "c"].map((name) => ({
        ...person(name),
        roles: ["GroupMember", ...(name == "c" ? [] : ["GroupAdmin"])],
      })),
    },
  });
  assert.equal(made.statusCode, 202);
  await settled(r);
};
const add = (r, by, name, roles, idempotency) =>
  r.request("add-principals.group.core", {
    root: group,
    payload: { principals: [{ ...person(name), roles }] },
    context: as(by),
    idempotency,
  });
const remove = (r, by, name, roles, idempotency) =>
  r.request("remove-principals.group.core", {
    root: group,
    payload: { principals: [{ ...person(name), ...(roles && { roles }) }] },
    context: as(by),
    idempotency,
  });
// Who the group lists as admins, and who holds the admin role in it.
const listed = async (r) =>
  [...((await r.store("core.group").aggregate(group)).state.admins || [])].sort();
const holding = async (r) => {
  const holders = [];
  for (const name of ["a", "b", "c", "d"]) {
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

// The roles someone holds in the group.
const rolesOf = async (r, name) =>
  (
    (await r.store("core.principal").aggregate(person(name).root))?.state.roles || []
  )
    .filter((role) => role.subject.root == group)
    .map((role) => role.id)
    .sort();
// The group's records of someone, oldest first, and what the last one says
// they are to hold.
const records = (r, name) =>
  of(r, "core.group", "set-principal-roles").filter(
    ({ payload }) => payload.principal.root == person(name).root
  );
const target = (r, name) => [...(records(r, name).at(-1)?.payload.roles || [])].sort();
// Everyone holds what the group's last record of them says, each record was
// written to its principal once, and the list of admins is who holds the
// admin role. Told apart: a role held off the list is more than the list
// says, and a place on the list with no role is less.
const agreed = async (r) => {
  for (const name of ["a", "b", "c", "d"]) {
    assert.deepEqual(await rolesOf(r, name), target(r, name), `the roles of ${name}`);
    assert.equal(
      of(r, "core.principal").filter(({ headers }) => headers.root == person(name).root)
        .length,
      records(r, name).length,
      `the writes to ${name}`
    );
  }
  const [holders, list] = [await holding(r), await listed(r)];
  assert.deepEqual(
    holders.filter((root) => !list.includes(root)),
    [],
    "MORE: the admin role is held off the list"
  );
  assert.deepEqual(
    list.filter((root) => !holders.includes(root)),
    [],
    "LESS: on the list without the admin role"
  );
};
const turn = () => new Promise(setImmediate);

race("every change to one person in a group, crossed with another: each is written or refused as its row says, and the list of admins and the roles agree after each", async (random) => {
  const r = await start();
  await grouped(r);
  jitter(stores(r), random);
  const groups = r.store("core.group");
  const { transaction } = groups.before;
  // Two changes to the group that have both read it before either writes:
  // one is written and the other loses its number.
  const crossed = async (...changes) => {
    await r.settled();
    const barrier = rendezvous(changes.length);
    groups.before.transaction = async () => {
      await transaction();
      await barrier();
    };
    const replies = await Promise.all(shuffled(random)(changes).map((change) => change()));
    groups.before.transaction = transaction;
    assert.deepEqual(statuses(replies).sort(), [202, 412]);
    await agreed(r);
  };
  const c = person("c").root;
  const admins = [person("a").root, person("b").root];

  // Two admins promote the same member at one moment.
  await crossed(
    () => add(r, "a", "c", ["GroupAdmin"]),
    () => add(r, "b", "c", ["GroupAdmin"])
  );
  assert.deepEqual(await listed(r), [...admins, c].sort());
  assert.deepEqual(await rolesOf(r, "c"), ["GroupAdmin", "GroupMember"]);
  // Promoting again changes nothing.
  assert.equal((await add(r, "a", "c", ["GroupAdmin"])).statusCode, 204);

  // One admin demotes them as another puts them out.
  await crossed(
    () => remove(r, "a", "c", ["GroupAdmin"]),
    () => remove(r, "b", "c")
  );
  assert.deepEqual(await listed(r), admins);
  const demoted = (await rolesOf(r, "c")).length == 1;
  assert.deepEqual(await rolesOf(r, "c"), demoted ? ["GroupMember"] : []);

  // Put out, if they were only demoted, and then nothing is left to remove.
  if (demoted) assert.equal((await remove(r, "a", "c")).statusCode, 202);
  assert.deepEqual(await rolesOf(r, "c"), []);
  assert.equal((await remove(r, "b", "c")).statusCode, 204);

  // Added as a member while an admin removes them. A removal that reads
  // before the addition is written finds nobody (204), or finds them and
  // loses its number to the addition (412), and they stay. One that reads
  // after it puts them out.
  const joined = statuses(
    await Promise.all(
      shuffled(random)([
        () => add(r, "a", "c", ["GroupMember"]),
        () => remove(r, "b", "c"),
      ]).map((change) => change())
    )
  ).sort();
  assert.ok(
    ["202,204", "202,412", "202,202"].includes(joined.join()),
    `answered ${joined}`
  );
  const out = joined[1] == 202;
  assert.deepEqual(await rolesOf(r, "c"), out ? [] : ["GroupMember"]);
  await agreed(r);
  if (out) assert.equal((await add(r, "a", "c", ["GroupMember"])).statusCode, 202);

  // Promoted as another admin puts them out.
  await crossed(
    () => add(r, "a", "c", ["GroupAdmin"]),
    () => remove(r, "b", "c")
  );
  const promoted = (await listed(r)).includes(c);
  assert.deepEqual(
    await rolesOf(r, "c"),
    promoted ? ["GroupAdmin", "GroupMember"] : []
  );
  await settled(r);
  await agreed(r);

  // What the group holds is what was accepted: its list of admins written
  // once when it was made, and once more for each change answered 202.
  assert.equal(
    of(r, "core.group", "set-admins").length,
    1 + 3 + (demoted ? 1 : 0) + (out ? 3 : 1)
  );
});

// The step that writes a record's roles to its principal. Held, a change's
// roles reach the principal when the test says, and the change is answered
// only then.
const roles = ({ step }) => step == "principal-roles";

// `some` says which of the roles that wait are delivered between rounds, and
// in what order. With none, every change is answered before the next round,
// and the seed only decides how the three of a round cross.
const crossing = (some) => async (random) => {
  const r = await start();
  await grouped(r);
  if (some) r.holdSteps(roles);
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

  const replies = [];
  let open = 0;
  for (let round = 0; round < 12; round++) {
    for (let sent = 0; sent < 3; sent++) {
      open++;
      replies.push(pick()().finally(() => open--));
    }
    if (!some) await Promise.all(replies);
    else {
      // The changes get some way, and now and then some roles are delivered,
      // in an order of their own.
      for (let turns = Math.floor(random() * 8); turns > 0; turns--) await turn();
      if (random() < 0.5) await r.deliverSteps(some(random));
    }
  }
  while (open) {
    await r.deliverSteps(shuffled(random));
    await turn();
  }
  const seen = reasons(await Promise.all(replies));
  await settled(r);

  // Each change was written, changed nothing, or lost its number.
  for (const reason of seen)
    assert.ok([202, 204, 412].includes(reason), `a change was answered ${reason}`);
  // Changes were written: this is not a run in which nothing happened.
  assert.ok(records(r, "c").length >= 4, `only ${records(r, "c").length - 1} changes were written`);
  await agreed(r);
};

race("promotions, demotions, removals and additions of one person, three at a time and picked by the seed: the group's list of admins, its records and the roles agree once every change is answered", crossing());

// The same with the roles of each change held on their way to the principal,
// so that a change's roles can be written long after those of the changes
// that followed it. The principal keeps the highest revision it is sent, so
// the last record is what is held whatever the order.
race(
  "the same, with each change's roles delivered late, out of order, and only some each time",
  crossing((random) => (waiting) =>
    shuffled(random)(waiting).slice(0, Math.ceil(random() * waiting.length))
  )
);

// Whether crossed or repeated changes can leave someone with more than the
// group's list of admins says: a role in the group after they were put out
// or demoted. Each probe holds the roles of every change on their way to
// the principal and delivers them in the order named.
const probe = async () => {
  const r = await start();
  await grouped(r);
  r.holdSteps(roles);
  return r;
};
const ok = async (reply, status = 202) => assert.equal((await reply).statusCode, status);
const inOrder = (waiting) => waiting;
const reversed = (waiting) => [...waiting].reverse();
// Changes sent one after another, each left waiting for its roles, which are
// then delivered in the order `order` gives: what each was answered.
const through = async (r, changes, order = inOrder) => {
  const replies = [];
  for (const change of changes) {
    replies.push(change());
    await turn();
    await turn();
  }
  await r.deliverSteps(order);
  return statuses(await Promise.all(replies));
};

// A removal sent twice writes one record, and the second sends that record
// to the principal again. The promotion after it is a later record. The
// removal's roles arriving once more after the promotion's, as a queue that
// delivers at least once can send them, are a lower revision and change
// nothing. Seed 160 of the race above met this ordering when a removal
// queued its own roles (STRESS_SEED=160).
test("a removal sent twice, then a promotion once the first removal's roles are delivered: the stale removal is ignored and the list and the roles agree", async () => {
  const r = await probe();
  assert.deepEqual(await through(r, [() => add(r, "a", "c", ["GroupAdmin"])]), [202]);
  assert.deepEqual(
    await through(r, [() => remove(r, "b", "c"), () => remove(r, "a", "c")]),
    [202, 202]
  );
  const [removal] = of(r, "core.principal", "set-group-roles").slice(-1);
  assert.deepEqual(removal.payload.roles, []);
  assert.deepEqual(await through(r, [() => add(r, "a", "c", ["GroupAdmin"])]), [202]);
  await settled(r);
  await agreed(r);
  await r.store("core.principal").seed([
    { root: removal.headers.root, action: "set-group-roles", payload: removal.payload },
  ]);

  assert.deepEqual(await rolesOf(r, "c"), ["GroupAdmin", "GroupMember"]);
  assert.deepEqual(await holding(r), await listed(r));
});

// The four orderings that left someone holding a role the group's list did
// not give them while each change queued its own roles. `changes` are sent
// in order, `by` being who sends the repeat, and none is answered until the
// roles are delivered.
const refused = "This group isn't accessible.";
const states = {
  // A promotion sent again before its roles are written is the same record,
  // sent to the principal once more. Putting the person out, or demoting
  // them, is a later record.
  "a promotion repeated before its roles are written, then the person is put out": {
    who: "c",
    changes: (r, by) => [
      () => add(r, "a", "c", ["GroupAdmin"]),
      () => add(r, by, "c", ["GroupAdmin"]),
      () => remove(r, "b", "c"),
    ],
    left: [],
  },
  "a promotion repeated before its roles are written, then the person is demoted": {
    who: "c",
    changes: (r, by) => [
      () => add(r, "a", "c", ["GroupAdmin"]),
      () => add(r, by, "c", ["GroupAdmin"]),
      () => remove(r, "b", "c", ["GroupAdmin"]),
    ],
    left: ["GroupMember"],
  },
  // The same of someone added as a member twice.
  "someone added as a member twice before the role is written, then put out": {
    who: "d",
    changes: (r, by) => [
      () => add(r, "a", "d", ["GroupMember"]),
      () => add(r, by, "d", ["GroupMember"]),
      () => remove(r, "b", "d"),
    ],
    left: [],
  },
  // A removal sent while an addition's role is on its way reads the record
  // of the addition, writes a later one and is answered 202.
  "someone is added as a member, and an admin puts them out before the role is written": {
    who: "d",
    changes: (r) => [() => add(r, "a", "d", ["GroupMember"]), () => remove(r, "b", "d")],
    left: [],
  },
};
// Two records wait, whoever repeated the first, and they hold what the last
// one says whichever is delivered first.
const left = async ({ who, changes, left }, by) => {
  for (const order of [inOrder, reversed]) {
    const r = await probe();
    const sent = changes(r, by);
    assert.deepEqual(
      await through(r, sent, (waiting) => {
        assert.equal(waiting.length, 2);
        return order(waiting);
      }),
      sent.map(() => 202)
    );
    await settled(r);
    assert.deepEqual(await rolesOf(r, who), left);
    await agreed(r);
  }
};

for (const [name, state] of Object.entries(states)) {
  test(`${name}, and the roles of the two are delivered in either order: they hold what the last change left them`, () =>
    left(state, "b"));
  // Sent again by the same admin it is the same.
  if (name.includes("twice") || name.startsWith("a promotion"))
    test(`${name}, repeated by the same admin, and the roles of the two are delivered in either order: they hold what the last change left them`, () =>
      left(state, "a"));
  // An admin puts them out afterwards, and nothing is left.
  test(`${name}: an admin then puts them out, and they hold nothing`, async () => {
    const r = await probe();
    await through(r, state.changes(r, "b"), reversed);
    assert.deepEqual(
      await through(r, [() => remove(r, "a", state.who)]),
      [state.left.length ? 202 : 204]
    );
    await settled(r);
    assert.deepEqual(await rolesOf(r, state.who), []);
    await agreed(r);
  });
}

test("a promotion repeated with the same idempotency value is one record, written to the principal once: put out afterwards, the person holds nothing", async () => {
  const r = await probe();
  assert.deepEqual(
    await through(
      r,
      [
        () => add(r, "a", "c", ["GroupAdmin"], "some-idempotency"),
        () => add(r, "a", "c", ["GroupAdmin"], "some-idempotency"),
        () => remove(r, "b", "c"),
      ],
      reversed
    ),
    [202, 202, 202]
  );
  await settled(r);
  assert.deepEqual(await rolesOf(r, "c"), []);
  await agreed(r);
});

// Nobody is told to wait for a change before theirs: an opposite change is
// the next record. Three records for one person wait at once, and whatever
// order their roles are delivered in, the last is what is held.
test("a promotion, a demotion and a promotion again, none of whose roles are written yet, delivered in every order: the person holds what the last one says", async () => {
  const orders = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const order of orders) {
    const r = await probe();
    assert.deepEqual(
      await through(
        r,
        [
          () => add(r, "a", "c", ["GroupAdmin"]),
          () => remove(r, "b", "c", ["GroupAdmin"]),
          () => add(r, "b", "c", ["GroupAdmin"]),
        ],
        (waiting) => {
          assert.equal(waiting.length, 3);
          return order.map((index) => waiting[index]);
        }
      ),
      [202, 202, 202]
    );
    await settled(r);
    assert.deepEqual(await rolesOf(r, "c"), ["GroupAdmin", "GroupMember"], `order ${order}`);
    await agreed(r);
  }
});

test("a change that is refused writes nothing: one that loses its number and one from someone who is no admin leave nobody a role", async () => {
  const r = await probe();
  // Two promotions of two people read the group before either writes it.
  const groups = r.store("core.group");
  groups.before.transaction = rendezvous(2);
  const crossed = [add(r, "a", "c", ["GroupAdmin"]), add(r, "b", "d", ["GroupAdmin"])];
  await turn();
  await turn();
  delete groups.before.transaction;
  // Only the winner's roles wait.
  assert.equal(await r.deliverSteps(), 1);
  const replies = await Promise.all(crossed);
  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  const [won, lost] = replies[0].statusCode == 202 ? ["c", "d"] : ["d", "c"];
  // A member who is no admin, and someone who is in no group.
  for (const by of [lost, "nobody"])
    for (const change of [
      () => add(r, by, "d", ["GroupAdmin"]),
      () => add(r, by, "d", ["GroupMember"]),
      () => remove(r, by, "a"),
    ])
      assert.deepEqual(reasons([await change()]), [refused]);

  assert.equal(r.stepsWaiting(), 0);
  await settled(r);
  assert.deepEqual(await rolesOf(r, won), ["GroupAdmin", "GroupMember"]);
  assert.deepEqual(await rolesOf(r, lost), lost == "c" ? ["GroupMember"] : []);
  assert.deepEqual(await rolesOf(r, "nobody"), []);
  await agreed(r);
});

test("a group keeps an admin who can act: two admins who remove each other at one moment, a sole admin put out by the one they promoted, and an admin who tries to leave", async () => {
  const r = await probe();
  const groups = r.store("core.group");
  groups.before.transaction = rendezvous(2);
  const each = [remove(r, "a", "b"), remove(r, "b", "a")];
  await turn();
  await turn();
  delete groups.before.transaction;
  // The winner's removal is written to the group, and its roles wait.
  assert.equal(r.stepsWaiting(), 1);
  const [stays, goes] = (await listed(r))[0] == person("a").root ? ["a", "b"] : ["b", "a"];
  assert.deepEqual(await listed(r), [person(stays).root]);
  // An admin can't remove or demote themselves.
  for (const roles of [undefined, ["GroupAdmin"]])
    assert.equal((await remove(r, stays, stays, roles)).statusCode, 403);

  // Put out, and at once refused, with the role still held until it is
  // taken: the list decides.
  assert.deepEqual(await rolesOf(r, goes), ["GroupAdmin", "GroupMember"]);
  for (const change of [
    () => add(r, goes, "d", ["GroupMember"]),
    () => add(r, goes, "d", ["GroupAdmin"]),
    () => remove(r, goes, "c"),
    () => remove(r, goes, stays),
  ])
    assert.deepEqual(reasons([await change()]), [refused]);
  assert.equal(await r.deliverSteps(), 1);
  assert.deepEqual(statuses(await Promise.all(each)).sort(), [202, 412]);

  // The sole admin promotes someone, who puts them out before their own
  // role is written: the list has them, so they may, and the group is theirs.
  const handed = [add(r, stays, "c", ["GroupAdmin"])];
  await turn();
  await turn();
  handed.push(remove(r, "c", stays));
  await turn();
  await turn();
  assert.deepEqual(reasons([await add(r, stays, "d", ["GroupMember"])]), [refused]);
  assert.equal(await r.deliverSteps(reversed), 2);
  assert.deepEqual(statuses(await Promise.all(handed)), [202, 202]);
  await settled(r);
  assert.deepEqual(await listed(r), [person("c").root]);
  assert.deepEqual(await holding(r), [person("c").root]);
  assert.deepEqual(await rolesOf(r, stays), []);
  assert.deepEqual(await rolesOf(r, "d"), []);
  assert.deepEqual(await through(r, [() => add(r, "c", "d", ["GroupMember"])]), [202]);
  await agreed(r);
});

// Every change takes the group's next number, one that adds a member and
// leaves the admins as they are too: so an addition read before its sender
// was put out is refused when it is written.
test("an admin is put out between the read and the write of their own addition of a member: the addition loses its number and nobody is added", async () => {
  const r = await start();
  await grouped(r);
  const groups = r.store("core.group");
  // Once, after the addition has read the group's list: at its next read,
  // of the group's record of the member.
  groups.before.aggregate = async (query) => {
    if (query["headers.root"] == group) return;
    delete groups.before.aggregate;
    await ok(remove(r, "b", "a"));
  };
  const reply = await add(r, "a", "d", ["GroupMember"]);
  await settled(r);

  assert.deepEqual(await listed(r), [person("b").root]);
  assert.deepEqual([reply.statusCode, await rolesOf(r, "d")], [412, []]);
  assert.deepEqual(records(r, "d"), []);
  await agreed(r);
});

// The record is written to the group before its roles are written to the
// principal, and the two are not one write. A change whose roles could not
// be written fails with its record kept. The record's notice writes them,
// and so does sending the change again.
for (const [by, mend] of [
  [
    "its notice, sent again",
    async (r, source) => statuses(await Promise.all(r.notify(source))),
  ],
  [
    "the same change, sent again",
    async (r) => statuses([await add(r, "a", "d", ["GroupMember"])]),
  ],
])
  test(`an addition whose role could not be written to the principal: the group's record is kept, and ${by} writes the role`, async () => {
    const r = await start();
    await grouped(r);
    const principals = r.store("core.principal");
    principals.before.transaction = () => {
      throw new Error("The principal store is away.");
    };
    const failed = await add(r, "a", "d", ["GroupMember"]);
    assert.notEqual(failed.statusCode, 202);
    // The record's own notice fails the same way, and is to be sent again.
    assert.deepEqual(statuses(await r.settled()).slice(-1), [503]);
    delete principals.before.transaction;
    assert.deepEqual(target(r, "d"), ["GroupMember"]);
    assert.deepEqual(await rolesOf(r, "d"), []);

    const [source] = records(r, "d");
    assert.deepEqual(await mend(r, source), [by.startsWith("its") ? 204 : 202]);
    await r.settled();
    assert.deepEqual(await rolesOf(r, "d"), ["GroupMember"]);
    await agreed(r);
    // Nothing is left to do.
    assert.equal((await add(r, "a", "d", ["GroupMember"])).statusCode, 204);
    assert.equal(records(r, "d").length, 1);
  });
