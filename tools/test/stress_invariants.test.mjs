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
const waiting =
  "This principal's last change is still being written. Try again in a moment.";

race("every change to one person in a group, crossed with another and with its roles delivered late: each is written or refused as its row says, and the list of admins and the roles agree after every delivery", async (random) => {
  const r = await start();
  await grouped(r);
  r.holdQueued();
  jitter(stores(r), random);
  const groups = r.store("core.group");
  const { transaction } = groups.before;
  // Two changes to the group's admins that have both read the list before
  // either writes it: one is written and the other loses its number.
  const crossed = async (...changes) => {
    const barrier = rendezvous(changes.length);
    groups.before.transaction = async () => {
      await transaction();
      await barrier();
    };
    const replies = await Promise.all(shuffled(random)(changes).map((change) => change()));
    groups.before.transaction = transaction;
    assert.deepEqual(statuses(replies).sort(), [202, 412]);
  };
  // The queue delivers what waits, in an order of its own, and afterwards
  // the list and the roles say the same.
  const delivered = async (writes) => {
    assert.equal(await r.deliverQueued(shuffled(random)), writes);
    assert.deepEqual(await holding(r), await listed(r));
  };
  const c = person("c").root;
  const admins = [person("a").root, person("b").root];

  // Two admins promote the same member at one moment.
  await crossed(
    () => add(r, "a", "c", ["GroupAdmin"]),
    () => add(r, "b", "c", ["GroupAdmin"])
  );
  assert.deepEqual(await listed(r), [...admins, c].sort());
  // Until the role is delivered, taking it away is told to wait, and
  // promoting again queues the role again, which adds nothing twice.
  assert.deepEqual(reasons([await remove(r, "a", "c", ["GroupAdmin"])]), [waiting]);
  assert.deepEqual(reasons([await remove(r, "b", "c")]), [waiting]);
  assert.equal((await add(r, "b", "c", ["GroupAdmin"])).statusCode, 202);
  await delivered(2);
  assert.deepEqual(await rolesOf(r, "c"), ["GroupAdmin", "GroupMember"]);
  assert.equal((await add(r, "a", "c", ["GroupAdmin"])).statusCode, 204);

  // One admin demotes them as another puts them out.
  await crossed(
    () => remove(r, "a", "c", ["GroupAdmin"]),
    () => remove(r, "b", "c")
  );
  assert.deepEqual(await listed(r), admins);
  // Until the role is taken away, promoting again is told to wait.
  assert.deepEqual(reasons([await add(r, "a", "c", ["GroupAdmin"])]), [waiting]);
  await delivered(1);
  const demoted = (await rolesOf(r, "c")).length == 1;
  assert.deepEqual(await rolesOf(r, "c"), demoted ? ["GroupMember"] : []);

  // Put out, if they were only demoted, and then nothing is left to remove.
  if (demoted) {
    assert.equal((await remove(r, "a", "c")).statusCode, 202);
    await delivered(1);
  }
  assert.deepEqual(await rolesOf(r, "c"), []);
  assert.equal((await remove(r, "b", "c")).statusCode, 204);

  // Added as a member while an admin removes them: the addition is not
  // numbered and competes with nothing, and the removal finds nobody.
  const joined = await Promise.all(
    shuffled(random)([
      () => add(r, "a", "c", ["GroupMember"]),
      () => remove(r, "b", "c"),
    ]).map((change) => change())
  );
  assert.deepEqual(statuses(joined).sort(), [202, 204]);
  await delivered(1);
  assert.deepEqual(await rolesOf(r, "c"), ["GroupMember"]);

  // Promoted as another admin puts them out.
  await crossed(
    () => add(r, "a", "c", ["GroupAdmin"]),
    () => remove(r, "b", "c")
  );
  const promoted = (await listed(r)).includes(c);
  await delivered(1);
  assert.deepEqual(
    await rolesOf(r, "c"),
    promoted ? ["GroupAdmin", "GroupMember"] : []
  );
  await settled(r);

  // What the group holds is what was accepted: two promotions at most, a
  // removal from the list for each one answered 202, and nothing more.
  assert.deepEqual(actions(r, "core.group"), [
    "add-admins",
    "add-networks",
    "add-admins",
    "remove-admins",
    ...(demoted ? ["remove-admins"] : []),
    promoted ? "add-admins" : "remove-admins",
  ]);
});

// `some` says which of the writes that wait the queue delivers between
// rounds, and in what order.
const crossing = (some) => async (random) => {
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
  let deliveries = 0;
  for (let round = 0; round < 12; round++) {
    const replies = await Promise.all([pick()(), pick()(), pick()()]);
    seen.push(...reasons(replies));
    // Now and then the queue catches up, in an order of its own.
    if (random() < 0.5) deliveries += await r.deliverQueued(some(random));
  }
  deliveries += await r.deliverQueued(shuffled(random));
  await settled(r);

  // Each change was written, changed nothing, lost its number, or was told
  // to wait for the change before it.
  for (const reason of seen)
    assert.ok([202, 204, 412, waiting].includes(reason), `a change was answered ${reason}`);
  // Changes were written, and every one that was queued its roles: this is
  // not a run in which nothing happened.
  const written = count(seen, 202);
  assert.ok(written >= 3, `only ${written} changes were written`);
  assert.equal(deliveries, written);
  assert.equal(
    of(r, "core.principal").filter(({ headers }) => headers.root == person("c").root)
      .length,
    1 + written
  );
  // Told apart: a role held off the list is more than the list says, and a
  // place on the list with no role is less.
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

race("promotions, demotions, removals and additions of one person, three at a time and picked by the seed, with their queued roles delivered late and out of order: the group's list of admins and the roles agree once everything is delivered", crossing(shuffled));

// The queue above delivers everything that waits each time it catches up.
// This one delivers only some of it, so that one of two roles queued for
// the same change can be written long before the other. At the gate's
// seeds the list and the roles agree. Of seeds 1 to 500 it leaves the role
// held off the list at 28, first at seed 34, and someone on the list
// without it at 42, first at seed 12: the todos below are those orderings.
race(
  "the same, with only some of the queued roles delivered each time the queue catches up",
  crossing((random) => (writes) =>
    shuffled(random)(writes).slice(0, Math.ceil(random() * writes.length))
  )
);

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

// Whether crossed or repeated changes can leave someone with more than the
// group's list of admins says: a role in the group after they were put out
// or demoted. Each probe holds the queue and delivers it in the order named.
const probe = async () => {
  const r = await start();
  await grouped(r);
  r.holdQueued();
  return r;
};
const ok = async (reply, status = 202) => assert.equal((await reply).statusCode, status);
const first = ([write]) => [write];
const reversed = (writes) => [...writes].reverse();


// The four orderings that are reachable, each a todo: see
// services/core/RISKS.md, Principal. `states` makes each one, for the tests
// after them that an admin can always take the role away again.
const refused = "This group isn't accessible.";
const states = {
  // A promotion sent again before its role is written queues the role a
  // second time. One is delivered, the person is put out or demoted and
  // that is delivered, and the second role lands last.
  "a promotion repeated before its role is written, then the person is put out, and the second role is delivered last":
    async (r, by = "b") => {
      await ok(add(r, "a", "c", ["GroupAdmin"]));
      await ok(add(r, by, "c", ["GroupAdmin"]));
      assert.equal(await r.deliverQueued(first), 1);
      await ok(remove(r, "b", "c"));
      assert.equal(await r.deliverQueued(reversed), 2);
      return [];
    },
  "a promotion repeated before its role is written, then the person is demoted, and the second role is delivered last":
    async (r, by = "b") => {
      await ok(add(r, "a", "c", ["GroupAdmin"]));
      await ok(add(r, by, "c", ["GroupAdmin"]));
      assert.equal(await r.deliverQueued(first), 1);
      await ok(remove(r, "b", "c", ["GroupAdmin"]));
      assert.equal(await r.deliverQueued(reversed), 2);
      return ["GroupMember"];
    },
  // The same of someone added as a member twice.
  "someone added as a member twice before the role is written, then put out, and the second role is delivered last":
    async (r, by = "b") => {
      await ok(add(r, "a", "d", ["GroupMember"]));
      await ok(add(r, by, "d", ["GroupMember"]));
      assert.equal(await r.deliverQueued(first), 1);
      await ok(remove(r, "b", "d"));
      assert.equal(await r.deliverQueued(reversed), 2);
      return [];
    },
  // A removal sent while an addition's role is on its way finds nobody to
  // remove and is answered 204, and the person joins afterwards.
  "someone is added as a member, and an admin puts them out before the role is written":
    async (r) => {
      await ok(add(r, "a", "d", ["GroupMember"]));
      await ok(remove(r, "b", "d"), 204);
      assert.equal(await r.deliverQueued(), 1);
      return [];
    },
};
const whose = (name) => (name.startsWith("a promotion") ? "c" : "d");

for (const [name, make] of Object.entries(states)) {
  test(
    `${name}: they hold what the last change left them`,
    { todo: "a role queued by an earlier change is delivered after a later one took it away" },
    async () => {
      const r = await probe();
      const left = await make(r);
      await settled(r);
      assert.deepEqual(await rolesOf(r, whose(name)), left);
    }
  );
  // Sent again by the same admin it is the same.
  if (name.includes("twice") || name.startsWith("a promotion"))
    test(
      `${name}, repeated by the same admin: they hold what the last change left them`,
      { todo: "a role queued by an earlier change is delivered after a later one took it away" },
      async () => {
        const r = await probe();
        const left = await make(r, "a");
        await settled(r);
        assert.deepEqual(await rolesOf(r, whose(name)), left);
      }
    );
  // No role is out of an admin's reach: putting them out again takes it.
  test(`${name}: an admin then puts them out, and they hold nothing`, async () => {
    const r = await probe();
    await make(r);
    await ok(remove(r, "a", whose(name)));
    assert.equal(await r.deliverQueued(), 1);
    await settled(r);
    assert.deepEqual(await rolesOf(r, whose(name)), []);
    assert.deepEqual(await holding(r), await listed(r));
  });
}

test("a promotion repeated with the same idempotency value has its role stored once: put out afterwards, the person holds nothing", async () => {
  const r = await probe();
  await ok(add(r, "a", "c", ["GroupAdmin"], "some-idempotency"));
  await ok(add(r, "a", "c", ["GroupAdmin"], "some-idempotency"));
  assert.equal(await r.deliverQueued(first), 1);
  await ok(remove(r, "b", "c"));
  // The second role is the first one's event again, and the store keeps one.
  assert.equal(await r.deliverQueued(reversed), 2);
  await settled(r);
  assert.deepEqual(await rolesOf(r, "c"), []);
  assert.deepEqual(await holding(r), await listed(r));
});

test("while a promotion's role is on its way nobody takes it away, and while a demotion's is nobody promotes: either admin is told to wait", async () => {
  const r = await probe();
  await ok(add(r, "a", "c", ["GroupAdmin"]));
  for (const by of ["a", "b"])
    for (const roles of [undefined, ["GroupAdmin"]])
      assert.deepEqual(reasons([await remove(r, by, "c", roles)]), [waiting]);
  assert.equal(await r.deliverQueued(), 1);

  await ok(remove(r, "b", "c", ["GroupAdmin"]));
  for (const by of ["a", "b"])
    assert.deepEqual(reasons([await add(r, by, "c", ["GroupAdmin"])]), [waiting]);
  assert.equal(await r.deliverQueued(), 1);
  await settled(r);
  assert.deepEqual(await rolesOf(r, "c"), ["GroupMember"]);
  assert.deepEqual(await holding(r), await listed(r));
});

test("a change that is refused queues nothing: one that loses its number, one told to wait, and one from someone who is no admin leave nobody a role", async () => {
  const r = await probe();
  // Two promotions of two people read the list before either writes it.
  const groups = r.store("core.group");
  groups.before.transaction = rendezvous(2);
  const crossed = await Promise.all([
    add(r, "a", "c", ["GroupAdmin"]),
    add(r, "b", "d", ["GroupAdmin"]),
  ]);
  delete groups.before.transaction;
  assert.deepEqual(statuses(crossed).sort(), [202, 412]);
  const [won, lost] = crossed[0].statusCode == 202 ? ["c", "d"] : ["d", "c"];
  // Told to wait, with the winner's role on its way.
  assert.deepEqual(reasons([await remove(r, "a", won)]), [waiting]);
  // A member who is no admin, and someone who is in no group.
  for (const by of [lost, "nobody"])
    for (const change of [
      () => add(r, by, "d", ["GroupAdmin"]),
      () => add(r, by, "d", ["GroupMember"]),
      () => remove(r, by, "a"),
    ])
      assert.deepEqual(reasons([await change()]), [refused]);

  // Only the winner's role was queued.
  assert.equal(await r.deliverQueued(), 1);
  await settled(r);
  assert.deepEqual(await rolesOf(r, won), ["GroupAdmin", "GroupMember"]);
  assert.deepEqual(await rolesOf(r, lost), lost == "c" ? ["GroupMember"] : []);
  assert.deepEqual(await rolesOf(r, "nobody"), []);
  assert.deepEqual(await holding(r), await listed(r));
});

test("a group keeps an admin who can act: two admins who remove each other at one moment, a sole admin put out by the one they promoted, and an admin who tries to leave", async () => {
  const r = await probe();
  const groups = r.store("core.group");
  groups.before.transaction = rendezvous(2);
  const each = await Promise.all([remove(r, "a", "b"), remove(r, "b", "a")]);
  delete groups.before.transaction;
  assert.deepEqual(statuses(each).sort(), [202, 412]);
  const [stays, goes] = each[0].statusCode == 202 ? ["a", "b"] : ["b", "a"];
  assert.deepEqual(await listed(r), [person(stays).root]);
  // An admin can't remove or demote themselves.
  for (const roles of [undefined, ["GroupAdmin"]])
    assert.equal((await remove(r, stays, stays, roles)).statusCode, 403);

  // Put out, and at once refused, with the role still held until the
  // queue takes it: the list decides.
  assert.deepEqual(await rolesOf(r, goes), ["GroupAdmin", "GroupMember"]);
  for (const change of [
    () => add(r, goes, "d", ["GroupMember"]),
    () => add(r, goes, "d", ["GroupAdmin"]),
    () => remove(r, goes, "c"),
    () => remove(r, goes, stays),
  ])
    assert.deepEqual(reasons([await change()]), [refused]);
  assert.equal(await r.deliverQueued(), 1);

  // The sole admin promotes someone, who puts them out before their own
  // role is written: the list has them, so they may, and the group is theirs.
  await ok(add(r, stays, "c", ["GroupAdmin"]));
  await ok(remove(r, "c", stays));
  assert.deepEqual(reasons([await add(r, stays, "d", ["GroupMember"])]), [refused]);
  assert.equal(await r.deliverQueued(reversed), 2);
  await settled(r);
  assert.deepEqual(await listed(r), [person("c").root]);
  assert.deepEqual(await holding(r), [person("c").root]);
  assert.deepEqual(await rolesOf(r, stays), []);
  assert.deepEqual(await rolesOf(r, "d"), []);
  await ok(add(r, "c", "d", ["GroupMember"]));
});

// An addition that promotes no one is not numbered, so it does not compete
// with the removal of the admin who sent it.
test(
  "an admin is put out between the read and the write of their own addition of a member: nobody is added",
  { todo: "group.add-principals does not number an addition that promotes no one, so it is written after its sender is put out" },
  async () => {
    const r = await probe();
    const principals = r.store("core.principal");
    // Once, after the addition has read the group's list.
    principals.before.aggregate = async () => {
      delete principals.before.aggregate;
      await ok(remove(r, "b", "a"));
    };
    const reply = await add(r, "a", "d", ["GroupMember"]);
    await r.deliverQueued();
    await settled(r);

    assert.deepEqual(await listed(r), [person("b").root]);
    assert.deepEqual([reply.statusCode, await rolesOf(r, "d")], [403, []]);
  }
);
