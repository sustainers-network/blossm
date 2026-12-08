// What happens when two runs of the same work overlap: the request that
// saved an event and that event's notice, two notices, or two requests.
// Every test holds both runs at a point after their reads and before a
// write, so that neither can see what the other is about to store.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "@blossm/crypt";
import runtime, { rendezvous } from "../runtime.mjs";
import access from "../../services/core/domains/session/commands/access/deps.js";

// `session.access` is run for real, so that it refuses what it would refuse.
// Signing needs a key: the token it makes here is a fixed text.
Object.assign(access, {
  signer: async () => ({}),
  createJwt: async () => "some-signed-token",
});

const network = "local.network";
const core = "services/core/domains";
const system = "services/system/domains";

const session = { root: "some-session-root", service: "core", network };
const context = { session, network };
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };

const start = async () => {
  const r = await runtime({
    network,
    stores: [
      ...["session", "scene", "principal", "group", "challenge", "account"].map(
        (domain) => `${core}/${domain}/event_store`
      ),
      ...["node", "key"].map((domain) => `${system}/${domain}/event_store`),
    ],
    commands: [
      `${core}/session/commands/upgrade`,
      `${core}/session/commands/access`,
      `${core}/session/commands/save`,
      `${core}/scene/commands/register`,
      `${core}/scene/commands/delete`,
      `${core}/challenge/commands/answer`,
      `${core}/challenge/commands/password`,
      `${core}/account/commands/register`,
      `${system}/node/commands/register`,
      `${system}/node/commands/verify`,
      `${system}/key/commands/create`,
    ],
  });
  await r.store("core.session").seed([{ root: session.root, action: "start" }]);
  return r;
};

// The actions each store holds, in order.
const actions = (r, name) =>
  r
    .store(name)
    .events()
    .map(({ headers }) => headers.action);

const statuses = (replies) => replies.map(({ statusCode }) => statusCode);

// A verified node, and the context of a session in its scene.
const node = { root: "some-node-root", service: "system", network };
const inNode = {
  ...context,
  domain: "node",
  node,
  scene: { root: "some-scene-root", service: "core", network },
  group: { root: "some-group-root", service: "core", network },
  principal: { root: "some-principal-root", service: "core", network },
};
const verifiedNode = (r) =>
  r.store("system.node").seed([
    {
      root: node.root,
      action: "register",
      payload: { network: "some.node-network" },
    },
    { root: node.root, action: "complete", payload: { scene: inNode.scene } },
    { root: node.root, action: "verify", payload: { verified: "some-date" } },
  ]);

test("key.create: the request and the notice both set up the key's principal", async () => {
  const r = await start();
  await verifiedNode(r);
  r.store("core.principal").before.transaction = rendezvous(2);

  const reply = await r.request("create.key.system", {
    payload: { name: "some-name", roles: ["some-role"] },
    context: inNode,
    claims,
  });
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.equal(reply.body.receipt.key.root, reply.body.root);
  assert.equal(typeof reply.body.secret, "string");
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(actions(r, "system.key"), ["create", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
});

test("key.create: two notices of one key both run its work for the first time", async () => {
  const r = await start();
  const [create] = await r.store("system.key").seed([
    {
      root: "some-key-root",
      action: "create",
      payload: {
        name: "some-name",
        roles: ["some-role"],
        principal: {
          root: "some-key-principal-root",
          service: "core",
          network,
        },
      },
      context: inNode,
    },
  ]);
  r.store("core.principal").before.transaction = rendezvous(2);

  const notices = await Promise.all([...r.notify(create), ...r.notify(create)]);

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "system.key"), ["create", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
});

const principal = { root: "some-principal-root", service: "core", network };
const upgrade = (r, idempotency = "some-step") =>
  r.request("upgrade.session.core", {
    payload: { principal },
    context,
    idempotency,
  });

test("session.upgrade: one step sent twice at one moment writes one upgrade and answers both", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const replies = await Promise.all([upgrade(r), upgrade(r)]);

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

test("session.upgrade: another event takes its number, and it writes at the next", async () => {
  const r = await start();
  const sessions = r.store("core.session");
  // Once, between the upgrade's read and its write.
  sessions.before.transaction = async () => {
    delete sessions.before.transaction;
    await sessions.seed([
      { root: session.root, action: "change-scene", payload: {} },
    ]);
  };

  const reply = await upgrade(r);

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(actions(r, "core.session"), [
    "start",
    "change-scene",
    "upgrade",
  ]);
});

test("session.upgrade: an upgrade written before the session was terminated is answered, and nothing more is written", async () => {
  const r = await start();
  await upgrade(r);
  await r.store("core.session").seed([
    {
      root: session.root,
      action: "terminate",
      payload: { terminated: "some-date" },
    },
  ]);

  const reply = await upgrade(r, "another-step");

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(actions(r, "core.session"), [
    "start",
    "upgrade",
    "terminate",
  ]);
});

test("session.upgrade: a session terminated before the upgrade is refused, also when that takes its number", async () => {
  const r = await start();
  const sessions = r.store("core.session");
  sessions.before.transaction = async () => {
    delete sessions.before.transaction;
    await sessions.seed([
      {
        root: session.root,
        action: "terminate",
        payload: { terminated: "some-date" },
      },
    ]);
  };

  const replies = [await upgrade(r), await upgrade(r, "another-step")];

  assert.deepEqual(statuses(replies), [400, 400]);
  assert.deepEqual(actions(r, "core.session"), ["start", "terminate"]);
});

const account = { root: "some-account-root", service: "core", network };
const give = (r, to) =>
  r.request("upgrade.session.core", { payload: { account: to }, context });

test("session.upgrade: two accounts at one moment, and the session is given one and refused the other", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const replies = await Promise.all([
    give(r, account),
    give(r, { ...account, root: "some-other-account-root" }),
  ]);

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.deepEqual(replies.find(({ error }) => error).error.toJSON().info, {
    reason: "session-has-account",
  });
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

test("session.upgrade: the same account twice at one moment is written once and answered twice", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const replies = await Promise.all([give(r, account), give(r, account)]);

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

test("a step that already wrote something else is still refused", async () => {
  const r = await start();
  const step = (root) =>
    r.store("core.principal").commitStep({
      consumer: "some.consumer.core",
      rule: "some.rule.core",
      operation: "some-operation",
      step: "some-step",
      eventData: [
        {
          event: {
            headers: {
              root,
              action: "add-roles",
              domain: "principal",
              service: "core",
              network,
            },
            payload: { roles: [] },
          },
        },
      ],
    });
  await step("some-root");

  await assert.rejects(step("some-other-root"), { statusCode: 409 });
  assert.equal((await step("some-root")).body.outcome, "duplicate");
});

// A challenge issued to the session, which an accepted answer gives a
// principal, with two events for one store to carry.
const challenge = { root: "some-challenge-root", service: "core", network };
const issued = async (r, { upgrade = { principal } } = {}) =>
  r.store("core.challenge").seed([
    {
      root: challenge.root,
      action: "issue",
      payload: {
        code: await hash("some-code"),
        expires: new Date(Date.now() + 60000).toISOString(),
        upgrade,
        claims,
        events: ["GroupMember", "GroupAdmin"].map((id) => ({
          domain: "principal",
          service: "core",
          action: "add-roles",
          root: principal.root,
          payload: { roles: [{ id }] },
        })),
      },
      context,
    },
  ]);
const answer = (r, code = "some-code") =>
  r.request("answer.challenge.core", {
    payload: { code },
    context: { ...context, challenge },
    claims,
  });
// One answer, with everything it sets off written once.
const oneAnswer = (r, before = []) => {
  assert.deepEqual(actions(r, "core.challenge"), [
    "issue",
    ...before,
    "answer",
    "complete",
  ]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "add-roles"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
};

test("challenge.answer: the request and the notice both upgrade the session", async () => {
  const r = await start();
  await issued(r);
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await answer(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, { ...context, challenge, principal });
  assert.deepEqual(statuses(notices), [204]);
  oneAnswer(r);
});

test("challenge.answer: two notices of one answer both run its work for the first time", async () => {
  const r = await start();
  const [{ payload }] = await issued(r);
  const [stored] = await r.store("core.challenge").seed([
    {
      root: challenge.root,
      action: "answer",
      payload: {
        answered: "some-date",
        answerNumber: 1,
        events: payload.events,
        upgrade: payload.upgrade,
      },
      context: { ...context, challenge },
    },
  ]);
  r.store("core.session").before.transaction = rendezvous(2);

  const notices = await Promise.all([...r.notify(stored), ...r.notify(stored)]);

  assert.deepEqual(statuses(notices), [204, 204]);
  oneAnswer(r);
});

test("challenge.answer: the right code sent twice at one moment writes one answer, answers both and uses no pickup", async () => {
  const r = await start();
  await issued(r);
  r.store("core.challenge").before.transaction = rendezvous(2);

  const replies = await Promise.all([answer(r), answer(r)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(statuses(notices), [204]);
  oneAnswer(r);
});

test("challenge.answer: a wrong guess takes the right code's number, and the answer is written at the next", async () => {
  const r = await start();
  await issued(r);
  const challenges = r.store("core.challenge");
  // Once, between the right answer's read and its write.
  let guess;
  challenges.before.transaction = async () => {
    delete challenges.before.transaction;
    guess = await answer(r, "some-wrong-code");
  };

  const reply = await answer(r);
  await r.settled();

  assert.equal(guess.error.message, "This code is wrong.");
  assert.equal(reply.statusCode, 202);
  oneAnswer(r, ["fail"]);
});

test("challenge.answer: requests for an answered challenge still compete for one pickup", async () => {
  const r = await start();
  await issued(r);
  await answer(r);
  await r.settled();
  r.store("core.challenge").before.transaction = rendezvous(2);

  const replies = await Promise.all([answer(r), answer(r)]);

  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  assert.deepEqual(actions(r, "core.challenge"), [
    "issue",
    "answer",
    "complete",
    "pickup",
  ]);
});

const subject = {
  root: "some-subject-root",
  domain: "some-domain",
  service: "some-service",
  network,
};
const registerScene = (r, from = context) =>
  r.request("register.scene.core", {
    payload: { subject },
    context: from,
    claims,
  });
// One scene, founded once, for a session that had no principal.
const oneScene = (r) => {
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles"]);
  assert.deepEqual(actions(r, "core.group"), ["add-admins", "add-networks"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
  return r.store("core.scene").events()[1].payload;
};

test("scene.register: the request and the notice both upgrade the session", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await registerScene(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(statuses(notices), [204]);
  const { scene, group, principal } = oneScene(r);
  assert.deepEqual(reply.body.receipt, { scene, group, principal });
  assert.deepEqual(reply.body.context, { ...context, principal });
});

test("scene.register: two notices of one scene both run its work for the first time", async () => {
  const r = await start();
  const [register] = await r.store("core.scene").seed([
    {
      root: "some-scene-root",
      action: "register",
      payload: {
        subject,
        group: { root: "some-group-root", service: "core", network },
        principal,
        foundingNetwork: network,
      },
      context,
    },
  ]);
  r.store("core.session").before.transaction = rendezvous(2);

  const notices = await Promise.all([
    ...r.notify(register),
    ...r.notify(register),
  ]);

  assert.deepEqual(statuses(notices), [204, 204]);
  oneScene(r);
});

test("scene.register: two requests from one session both find no scene, and both are answered with the one that is written", async () => {
  const r = await start();
  r.store("core.scene").before.transaction = rendezvous(2);

  const replies = await Promise.all([registerScene(r), registerScene(r)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(statuses(notices), [204]);
  const { scene, group, principal } = oneScene(r);
  for (const reply of replies)
    assert.deepEqual(reply.body.receipt, { scene, group, principal });
});

test("scene.register: two sessions both find no scene, and the one that loses is refused as it would be later", async () => {
  const r = await start();
  const other = { ...session, root: "some-other-session-root" };
  await r.store("core.session").seed([{ root: other.root, action: "start" }]);
  r.store("core.scene").before.transaction = rendezvous(2);

  const replies = await Promise.all([
    registerScene(r),
    registerScene(r, { ...context, session: other }),
  ]);
  await r.settled();

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.equal(
    replies.find(({ error }) => error).error.message,
    "This subject already has a scene."
  );
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
});

test("node.register: the request and the notice both ask for the scene before either has written it", async () => {
  const r = await start();
  r.store("core.scene").before.transaction = rendezvous(2);

  const reply = await r.request("register.node.system", {
    payload: { network: "some.node-network" },
    context,
    claims,
    idempotency: "some-idempotency",
  });
  const notices = await r.settled();

  assert.equal(reply.error, undefined);
  assert.equal(reply.statusCode, 202);
  assert.ok(notices.length >= 2);
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(actions(r, "system.node"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles"]);
  assert.deepEqual(actions(r, "core.group"), ["add-admins", "add-networks"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
  const [, complete] = r.store("core.scene").events();
  const { scene, group, principal } = complete.payload;
  assert.deepEqual(reply.body.receipt.scene, scene);
  assert.deepEqual(reply.body.receipt.group, group);
  assert.deepEqual(reply.body.receipt.principal, principal);
  assert.deepEqual(reply.body.context, { ...context, principal });
});

test("node.register: two notices of one node both ask for the scene before either has written it", async () => {
  const r = await start();
  const [register] = await r.store("system.node").seed([
    {
      root: node.root,
      action: "register",
      payload: { network: "some.node-network" },
      context,
    },
  ]);
  r.store("core.scene").before.transaction = rendezvous(2);

  await Promise.all([...r.notify(register), ...r.notify(register)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(notices), [204, 204, 204]);
  assert.deepEqual(actions(r, "system.node"), ["register", "complete"]);
  oneScene(r);
});

const registerNode = (r, to = "some.node-network") =>
  r.request("register.node.system", {
    payload: { network: to },
    context,
    claims,
    idempotency: "some-idempotency",
  });

test("node.register: one value sent twice at one moment registers one node and answers both with it", async () => {
  const r = await start();
  r.store("system.node").before.transaction = rendezvous(2);

  const replies = await Promise.all([registerNode(r), registerNode(r)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(replies[0].body.receipt, replies[1].body.receipt);
  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "system.node"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
});

test("node.register: one value sent for two networks at one moment registers one, and the other is refused as it would be later", async () => {
  const r = await start();
  r.store("system.node").before.transaction = rendezvous(2);

  const replies = await Promise.all([
    registerNode(r),
    registerNode(r, "some.other-network"),
  ]);
  await r.settled();

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.equal(
    replies.find(({ error }) => error).error.message,
    "This idempotency value registered another network."
  );
  assert.deepEqual(actions(r, "system.node"), ["register", "complete"]);
});

// The released store reads a step by looking for each of its events on its
// own. A run that looks while another run commits the step can find one
// event and not the other, and is then refused with 409 as if the step had
// written something else. This is what a healthy `node.register` was once
// answered. It is the store's to mend, in `@blossm/event-store-commit-step`:
// a step is committed whole, so a second look after a partial one sees all
// of it. Until then this test fails, and is counted as to do.
test(
  "scene.register: a run reads the group's step while the other run is committing it",
  {
    todo: "@blossm/event-store-commit-step reads a step again before refusing it",
  },
  async () => {
    const r = await start();
    const [register] = await r.store("core.scene").seed([
      {
        root: "some-scene-root",
        action: "register",
        payload: {
          subject,
          group: { root: "some-group-root", service: "core", network },
          principal,
          foundingNetwork: network,
        },
        context: { ...context, principal },
      },
    ]);
    const groups = r.store("core.group");
    const until = async (met) => {
      while (!met()) await new Promise(setImmediate);
    };
    // Each run looks three times: for the step's two events and for a third
    // that would make it another step. The first run's looks find nothing.
    // The second run's first look comes before the first run's commit, and
    // its other two after.
    let looks = 0;
    groups.before.find = async () => {
      if (++looks > 4) await until(() => groups.events().length);
    };
    groups.before.transaction = () => until(() => looks >= 4);

    const notices = await Promise.all([
      ...r.notify(register),
      ...r.notify(register),
    ]);

    assert.deepEqual(statuses(notices), [204, 204]);
    assert.deepEqual(actions(r, "core.group"), ["add-admins", "add-networks"]);
  }
);

test("scene.delete: two deletes at one moment write one, and the other is answered as for a deleted scene", async () => {
  const r = await start();
  await r.store("core.group").seed([
    {
      root: inNode.group.root,
      action: "add-admins",
      payload: { admins: [inNode.principal.root] },
    },
  ]);
  await r.store("core.scene").seed([
    {
      root: inNode.scene.root,
      action: "register",
      payload: { group: inNode.group, principal: inNode.principal },
    },
    {
      root: inNode.scene.root,
      action: "complete",
      payload: { source: "some-register-event-hash" },
    },
  ]);
  r.store("core.scene").before.transaction = rendezvous(2);
  const remove = () =>
    r.request("delete.scene.core", {
      payload: { scene: inNode.scene },
      context: inNode,
    });

  const replies = await Promise.all([remove(), remove()]);

  assert.deepEqual(statuses(replies).sort(), [202, 204]);
  assert.deepEqual(actions(r, "core.scene"), [
    "register",
    "complete",
    "delete",
  ]);
});

test("node.verify: two verifies at one moment write one, and the other is answered as for a verified node", async () => {
  const r = await start();
  await r.store("system.node").seed([
    {
      root: node.root,
      action: "register",
      payload: { network: "some.node-network" },
    },
    { root: node.root, action: "complete", payload: { scene: inNode.scene } },
  ]);
  r.store("system.node").before.transaction = rendezvous(2);
  const verify = () => r.request("verify.node.system", { context: inNode });

  const replies = await Promise.all([verify(), verify()]);

  assert.deepEqual(statuses(replies).sort(), [202, 204]);
  assert.deepEqual(actions(r, "system.node"), [
    "register",
    "complete",
    "verify",
  ]);
});

const registerAccount = (r, { username = "some-username", from = context } = {}) =>
  r.request("register.account.core", {
    payload: { username, password: "some-password" },
    context: from,
    claims,
  });
// What the account store holds besides the counts of who asked.
const accountActions = (r) =>
  actions(r, "core.account").filter((action) => action != "request");
// One account, set up once, for a session that had no principal.
const oneAccount = (r) => {
  assert.deepEqual(accountActions(r), [
    "register-username",
    "claim-session",
    "complete",
  ]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
  const { account, principal } = r
    .store("core.account")
    .events()
    .find(({ headers }) => headers.action == "complete").payload;
  return { account, principal };
};

test("account.register: the request and the notice both upgrade the session", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await registerAccount(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(statuses(notices), [204]);
  const { account, principal } = oneAccount(r);
  assert.deepEqual(reply.body.receipt, { account, principal });
  assert.deepEqual(reply.body.context, { ...context, account, principal });
});

test("account.register: two notices of one account both run its work for the first time", async () => {
  const r = await start();
  const account = { root: "some-account-root", service: "core", network };
  const [register] = await r.store("core.account").seed([
    {
      root: account.root,
      action: "register-username",
      payload: {
        username: "some-username",
        password: "some-password-hash",
        account,
        principal,
        initiator: "some-session-hash",
      },
      context,
    },
  ]);
  r.store("core.session").before.transaction = rendezvous(2);

  const notices = await Promise.all([
    ...r.notify(register),
    ...r.notify(register),
  ]);

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "core.account"), ["register-username", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

test("account.register: two requests from one session for one username both find no account, and both are answered with the one that is written", async () => {
  const r = await start();
  r.store("core.account").before.transaction = rendezvous(2);

  const replies = await Promise.all([registerAccount(r), registerAccount(r)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(statuses(notices), [204]);
  const { account, principal } = oneAccount(r);
  for (const reply of replies)
    assert.deepEqual(reply.body.receipt, { account, principal });
});

test("account.register: two sessions both find a username free, and the one that loses is told it is taken", async () => {
  const r = await start();
  const other = { ...session, root: "some-other-session-root" };
  await r.store("core.session").seed([{ root: other.root, action: "start" }]);
  r.store("core.account").before.transaction = rendezvous(2);

  const replies = await Promise.all([
    registerAccount(r),
    registerAccount(r, { from: { ...context, session: other } }),
  ]);
  await r.settled();

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.deepEqual(replies.find(({ error }) => error).error.toJSON().info, {
    reason: "username-unavailable",
  });
  assert.deepEqual(accountActions(r), [
    "register-username",
    "claim-session",
    "complete",
  ]);
});

test("account.register: one session asks for two usernames at one moment, and gets one account", async () => {
  const r = await start();
  r.store("core.account").before.transaction = rendezvous(2);

  const replies = await Promise.all([
    registerAccount(r),
    registerAccount(r, { username: "some-other-username" }),
  ]);
  await r.settled();

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.deepEqual(replies.find(({ error }) => error).error.toJSON().info, {
    reason: "session-has-account",
  });
  // Nothing is kept of the username that lost: it is still free.
  oneAccount(r);
  assert.deepEqual(statuses(await r.settled()), [204]);
});

// The account a session holds, and how many times it was given one.
const held = async (r) => {
  const { state } = await r.store("core.session").aggregate(session.root);
  return {
    account: state.account,
    upgrades: actions(r, "core.session").filter((a) => a == "upgrade").length,
  };
};
const emailAccount = { root: "some-email-account-root", service: "core", network };

test("one session, an email's code answered and a username registered at one moment: the session is given one account, both accounts are finished, and the other request is refused", async () => {
  const r = await start();
  await issued(r, { upgrade: { account: emailAccount, principal } });
  r.store("core.session").before.transaction = rendezvous(2);

  const [answered, registered] = await Promise.all([
    answer(r),
    registerAccount(r),
  ]);
  const notices = await r.settled();

  // Neither is left for its notice to try again.
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(actions(r, "core.challenge"), ["issue", "answer", "complete"]);
  assert.deepEqual(accountActions(r), [
    "register-username",
    "claim-session",
    "complete",
  ]);
  const { account: given, upgrades } = await held(r);
  assert.equal(upgrades, 1);
  const { account: username } = r
    .store("core.account")
    .events()
    .find(({ headers }) => headers.action == "complete").payload;
  if (given.root == emailAccount.root) {
    assert.equal(answered.statusCode, 202);
    assert.deepEqual(answered.body.context.account, emailAccount);
    // `session.access` signs nothing for an account the session lacks.
    assert.equal(registered.statusCode, 403);
  } else {
    assert.deepEqual(given, username);
    assert.equal(registered.statusCode, 202);
    assert.deepEqual(answered.error.toJSON().info, {
      reason: "session-has-account",
    });
  }
  // Asked again, each is answered as before and nothing more is given.
  const again = [await answer(r), await registerAccount(r)];
  assert.deepEqual(statuses(again), statuses([answered, registered]));
  assert.equal((await held(r)).upgrades, 1);
});

test("a session with an account, then another account's code answered with a token from before: the answer ends, is refused, and the session keeps its account", async () => {
  const r = await start();
  await registerAccount(r);
  await r.settled();
  const { account: username } = await held(r);
  await issued(r, { upgrade: { account: emailAccount, principal } });

  const reply = await answer(r);
  const notices = await r.settled();

  assert.deepEqual(reply.error.toJSON().info, { reason: "session-has-account" });
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await held(r), { account: username, upgrades: 1 });
  assert.equal(
    r.store("core.challenge").events().at(-1).payload.outcome,
    "session-has-account"
  );
});

test("a session signed in with an email, then a username registered with a token from before: the account is finished without the session, which keeps its own", async () => {
  const r = await start();
  await issued(r, { upgrade: { account: emailAccount, principal } });
  await answer(r);
  await r.settled();

  const reply = await registerAccount(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 403);
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await held(r), { account: emailAccount, upgrades: 1 });
  assert.deepEqual(accountActions(r), [
    "register-username",
    "claim-session",
    "complete",
  ]);
});

test("a session signed in with an email signs in to the same account again, and is answered with nothing more written to it", async () => {
  const r = await start();
  await issued(r, { upgrade: { account: emailAccount, principal } });
  await answer(r);
  await r.settled();
  await r.store("core.challenge").seed([
    {
      root: "some-second-challenge-root",
      action: "issue",
      payload: {
        code: await hash("some-code"),
        expires: new Date(Date.now() + 60000).toISOString(),
        upgrade: { account: emailAccount, principal },
        claims,
      },
      context,
    },
  ]);

  const reply = await r.request("answer.challenge.core", {
    payload: { code: "some-code" },
    context: {
      ...context,
      challenge: { ...challenge, root: "some-second-challenge-root" },
    },
    claims,
  });
  await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context.account, emailAccount);
  assert.deepEqual(await held(r), { account: emailAccount, upgrades: 1 });
});

// The account of `some-username`, on the root worked out from that name, and
// the root of this session's proof, worked out from the session's.
const usernameAccount = {
  root: "898cb85a-2ec5-4b46-9ed2-969b1d4a58c1",
  service: "core",
  network,
};
const proofRoot = "f271617e-a080-4128-9c02-937b89dadd98";
const hashed = await hash("some-password");
const other = { ...session, root: "some-other-session-root" };
// Registered from another session. Left unfinished, it has only its first
// event, written by that session's request.
const registered = async (r, { finished = true } = {}) => {
  await r.store("core.session").seed([{ root: other.root, action: "start" }]);
  return r.store("core.account").seed([
    {
      root: usernameAccount.root,
      action: "register-username",
      payload: {
        username: "some-username",
        password: hashed,
        account: usernameAccount,
        principal,
        initiator: "some-session-hash",
      },
      context: { ...context, session: other },
    },
    ...(finished
      ? [
          {
            root: usernameAccount.root,
            action: "complete",
            payload: { source: "some-register-event-hash", outcome: "registered" },
          },
        ]
      : []),
  ]);
};
const signIn = (r, password = "some-password") =>
  r.request("password.challenge.core", {
    payload: { username: "some-username", password },
    context,
    claims,
  });
// What the challenge store holds besides the counts of passwords tried.
const proofActions = (r) =>
  actions(r, "core.challenge").filter((action) => action != "request");
const signedIn = { ...context, account: usernameAccount, principal };

test("challenge.password: the request and the notice both upgrade the session", async () => {
  const r = await start();
  await registered(r);
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await signIn(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.receipt, { account: usernameAccount });
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(proofActions(r), ["authenticate", "complete"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);
  // The proof names neither the username nor the password.
  const stored = JSON.stringify(r.store("core.challenge").events());
  assert(!stored.includes("some-username") && !stored.includes("some-password"));
});

test("challenge.password: two notices of one proof both run its work for the first time", async () => {
  const r = await start();
  const [proof] = await r.store("core.challenge").seed([
    {
      root: proofRoot,
      action: "authenticate",
      payload: {
        authenticated: "some-date",
        authenticationNumber: 0,
        method: "password",
        upgrade: { account: usernameAccount, principal },
      },
      context,
    },
  ]);
  r.store("core.session").before.transaction = rendezvous(2);

  const notices = await Promise.all([...r.notify(proof), ...r.notify(proof)]);

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "core.challenge"), ["authenticate", "complete"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
});

test("challenge.password: the right password sent twice at one moment writes one proof, answers both and uses no pickup", async () => {
  const r = await start();
  await registered(r);
  // Both have read that the session has no proof before either writes one.
  r.store("core.challenge").before.aggregate = rendezvous(2, {
    only: (query) => query["headers.root"] == proofRoot,
  });

  const replies = await Promise.all([signIn(r), signIn(r)]);
  const notices = await r.settled();

  assert.deepEqual(statuses(replies), [202, 202]);
  for (const reply of replies) assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(proofActions(r), ["authenticate", "complete"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);
});

test("challenge.password: a caller whose answer was lost sends the same again, and is answered from the stored proof with one pickup", async () => {
  const r = await start();
  await registered(r);
  await signIn(r);
  await r.settled();

  const reply = await signIn(r);
  const wrong = await signIn(r, "some-wrong-password");

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(wrong.error.toJSON().info, { reason: "credentials" });
  assert.deepEqual(proofActions(r), [
    "authenticate",
    "complete",
    "pickup",
    "pickup",
  ]);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);
});

test("challenge.password: a wrong password and an unknown username are refused alike, with only the tries counted", async () => {
  const r = await start();
  await registered(r);

  const wrong = await signIn(r, "some-wrong-password");
  const unknown = await r.request("password.challenge.core", {
    payload: { username: "some-unknown-username", password: "some-password" },
    context,
    claims,
  });

  assert.equal(wrong.statusCode, 400);
  assert.deepEqual(wrong.error.toJSON(), unknown.error.toJSON());
  assert.deepEqual(wrong.error.toJSON().info, { reason: "credentials" });
  assert.deepEqual(actions(r, "core.challenge"), Array(4).fill("request"));
  assert.deepEqual(actions(r, "core.session"), ["start", "start"]);
});

test("challenge.password: an account whose setup stopped partway is finished before it is signed in to", async () => {
  const r = await start();
  await registered(r, { finished: false });

  const reply = await signIn(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(actions(r, "core.account"), ["register-username", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
  // The session it was registered from was given it too, as its setup does.
  assert.deepEqual(actions(r, "core.session"), [
    "start",
    "start",
    "upgrade",
    "upgrade",
  ]);
  assert.deepEqual(proofActions(r), ["authenticate", "complete"]);
});

test("one session, a password and an email's code at one moment: the session is given one account, both proofs are finished, and the other request is refused", async () => {
  const r = await start();
  await registered(r);
  await issued(r, { upgrade: { account: emailAccount, principal } });
  r.store("core.session").before.transaction = rendezvous(2);

  const [answered, signed] = await Promise.all([answer(r), signIn(r)]);
  const notices = await r.settled();

  // Neither is left for its notice to try again.
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(proofActions(r).sort(), [
    "answer",
    "authenticate",
    "complete",
    "complete",
    "issue",
  ]);
  const { account: given, upgrades } = await held(r);
  assert.equal(upgrades, 1);
  const refusal = { reason: "session-has-account" };
  if (given.root == emailAccount.root) {
    assert.equal(answered.statusCode, 202);
    assert.deepEqual(signed.error.toJSON().info, refusal);
  } else {
    assert.deepEqual(given, usernameAccount);
    assert.equal(signed.statusCode, 202);
    assert.deepEqual(answered.error.toJSON().info, refusal);
  }
  // Asked again, each is answered as before and nothing more is given.
  const again = [await answer(r), await signIn(r)];
  assert.deepEqual(statuses(again), statuses([answered, signed]));
  assert.equal((await held(r)).upgrades, 1);
});

test("a session signed in with an email, then a password sent with a token from before: the sign-in ends, is refused, and the session keeps its account", async () => {
  const r = await start();
  await registered(r);
  await issued(r, { upgrade: { account: emailAccount, principal } });
  await answer(r);
  await r.settled();

  const reply = await signIn(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 409);
  assert.deepEqual(reply.error.toJSON().info, { reason: "session-has-account" });
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await held(r), { account: emailAccount, upgrades: 1 });
});

test("a session that ended before its code was answered: the answer ends, is refused the same each time, and its notice is not sent again", async () => {
  const r = await start();
  await r.store("core.session").seed([
    {
      root: session.root,
      action: "terminate",
      payload: { terminated: "some-date" },
    },
  ]);
  await issued(r, { upgrade: { account: emailAccount, principal } });

  const replies = [await answer(r)];
  const notices = await r.settled();
  replies.push(await answer(r));

  for (const reply of replies) {
    assert.equal(reply.statusCode, 400);
    assert.deepEqual(reply.error.toJSON().info, { reason: "session-terminated" });
  }
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(actions(r, "core.challenge"), [
    "issue",
    "answer",
    "complete",
    "pickup",
  ]);
  assert.deepEqual(actions(r, "core.session"), ["start", "terminate"]);
});

// A visitor who registered a scene, and so holds roles on a principal of
// their own, then signs in with a username and password through
// `session.save`, which works out the merge.
const visitorWithScene = async (r) => {
  await registered(r);
  // A registered account's principal has its first role.
  await r.store("core.principal").seed([
    {
      root: principal.root,
      action: "add-roles",
      payload: { roles: [{ id: "AccountAdmin", subject: usernameAccount }] },
    },
  ]);
  const {
    body: { context: visitor },
  } = await registerScene(r);
  await r.settled();
  return visitor;
};
const saveWithPassword = (r, from) =>
  r.request("save.session.core", {
    payload: { username: "some-username", password: "some-password" },
    context: from,
    claims,
  });
const rolesOf = async (r, root) =>
  ((await r.store("core.principal").aggregate(root)).state.roles || []).map(
    ({ id }) => id
  );

test("session.save with a password, from a session that registered a scene: the request and the notice hand its roles to the account's principal once, then give the session the account", async () => {
  const r = await start();
  const visitor = await visitorWithScene(r);
  const held = await rolesOf(r, visitor.principal.root);
  assert(held.length);
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await saveWithPassword(r, visitor);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  // Nothing is left for a notice to try again.
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await rolesOf(r, visitor.principal.root), []);
  assert.deepEqual(await rolesOf(r, principal.root), ["AccountAdmin", ...held]);
  // The scene's group lists the account's principal where the visitor's was.
  assert.deepEqual(actions(r, "core.group").slice(-1), ["replace-admins"]);
  assert.deepEqual(proofActions(r), ["authenticate", "complete"]);
  assert.deepEqual(
    actions(r, "core.principal").slice(-2),
    ["add-roles", "remove-roles"]
  );
  assert.deepEqual(actions(r, "core.session"), [
    "start",
    "start",
    "upgrade",
    "upgrade",
  ]);
});

test("session.save with a password, when the session's principal changes after the merge was worked out: nothing is handed over or given, and the same password then signs in with the merge worked out anew", async () => {
  const r = await start();
  const visitor = await visitorWithScene(r);
  const principals = r.store("core.principal");
  // Another role lands on the visitor's principal before the merge is written.
  principals.before.transaction = async () => {
    delete principals.before.transaction;
    await principals.seed([
      {
        root: visitor.principal.root,
        action: "add-roles",
        payload: { roles: [{ id: "SomeLaterRole", subject: usernameAccount }] },
      },
    ]);
  };

  const stale = await saveWithPassword(r, visitor);
  const notices = await r.settled();

  assert.equal(stale.statusCode, 409);
  assert.deepEqual(stale.error.toJSON().info, { reason: "stale-merge" });
  // Nothing is left for a notice to try again.
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await rolesOf(r, principal.root), ["AccountAdmin"]);
  assert.equal((await rolesOf(r, visitor.principal.root)).includes("SomeLaterRole"), true);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);

  const reply = await saveWithPassword(r, visitor);
  await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(await rolesOf(r, visitor.principal.root), []);
  assert.equal((await rolesOf(r, principal.root)).includes("SomeLaterRole"), true);
  assert.deepEqual(proofActions(r), [
    "authenticate",
    "complete",
    "pickup",
    "authenticate",
    "complete",
  ]);
});

test("session.save with a password after a stale merge, sent twice so that the second reads the new proof before it is finished: one new proof, both answered the same, and it is picked up afterwards", async () => {
  const r = await start();
  const visitor = await visitorWithScene(r);
  const principals = r.store("core.principal");
  principals.before.transaction = async () => {
    delete principals.before.transaction;
    await principals.seed([
      {
        root: visitor.principal.root,
        action: "add-roles",
        payload: { roles: [{ id: "SomeLaterRole", subject: usernameAccount }] },
      },
    ]);
  };
  const stale = await saveWithPassword(r, visitor);
  await r.settled();
  assert.deepEqual(stale.error.toJSON().info, { reason: "stale-merge" });

  // The first writes its new proof, and before it writes that proof's merge
  // the second is sent and answered.
  let second;
  principals.before.transaction = async () => {
    delete principals.before.transaction;
    second = await saveWithPassword(r, visitor);
  };
  const first = await saveWithPassword(r, visitor);
  await r.settled();

  assert.deepEqual(statuses([first, second]), [202, 202]);
  assert.deepEqual(second.body.context, first.body.context);
  assert.deepEqual(
    proofActions(r).filter((action) => action == "authenticate").length,
    2
  );
  assert.deepEqual(await rolesOf(r, visitor.principal.root), []);

  const later = await saveWithPassword(r, visitor);

  assert.equal(later.statusCode, 202);
  assert.deepEqual(later.body.context, signedIn);
  assert.deepEqual(
    proofActions(r).filter((action) => action == "authenticate").length,
    2
  );
});
