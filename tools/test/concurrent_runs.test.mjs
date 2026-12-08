// What happens when two runs of the same work overlap: the request that
// saved an event and that event's notice, two notices, or two requests.
// Every test holds both runs at a point after their reads and before a
// write, so that neither can see what the other is about to store.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hash } from "@blossm/crypt";
import runtime, { rendezvous } from "../runtime.mjs";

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
      `${core}/scene/commands/register`,
      `${core}/scene/commands/delete`,
      `${core}/challenge/commands/answer`,
      `${core}/account/commands/register`,
      `${system}/node/commands/register`,
      `${system}/node/commands/verify`,
      `${system}/key/commands/create`,
    ],
    // Signing needs a key. What it is sent is what the test reads.
    standIns: {
      "access.session.core": ({ context }) => ({
        context,
        _tokens: [{ type: "access", value: "some-signed-token" }],
      }),
    },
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
const issued = async (r) =>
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
