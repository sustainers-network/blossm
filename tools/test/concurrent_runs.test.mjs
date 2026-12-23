// What happens when two runs of the same work overlap: the request that
// saved an event and that event's notice, two notices, or two requests.
// Every test holds both runs at a point after their reads and before a
// write, so that neither can see what the other is about to store.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { test } from "node:test";
import { compare, hash } from "@blossm/crypt";
import runtime, { rendezvous } from "../runtime.mjs";
import access from "../../services/core/domains/session/commands/access/deps.js";
import issue from "../../services/core/domains/challenge/commands/issue/deps.js";
import save from "../../services/core/domains/session/commands/save/deps.js";
import adding from "../../services/core/domains/account/commands/add-email/deps.js";
import recovering from "../../services/core/domains/account/commands/recover-password/deps.js";
import enabling from "../../services/core/domains/account/commands/enable-email-factor/deps.js";
import owing from "../../services/core/domains/challenge/commands/issue-factor/deps.js";
import beginning from "../../services/core/domains/account/commands/begin-authenticator/deps.js";
import verifying from "../../services/core/domains/account/commands/verify-authenticator/deps.js";
import starting from "../../services/core/domains/session/commands/start/deps.js";
import opening from "../../services/system/domains/connection/commands/open/deps.js";

// `session.access` is run for real, so that it refuses what it would refuse.
// Signing needs a key: the token it makes here is a fixed text.
Object.assign(access, {
  signer: async () => ({}),
  createJwt: async () => "some-signed-token",
});

// `session.start` and `connection.open` are run for real as well. A
// connection's token here is the context `connection.open` signed.
const connections = [];
Object.assign(starting, {
  signer: async () => ({}),
  createJwt: async () => "some-session-token",
});
Object.assign(opening, {
  signer: async () => ({}),
  createJwt: async ({ payload }) => {
    connections.push(payload.context);
    return "some-connection-token";
  },
});

// The commands that read an address are run for real too. Each needs a key
// or a secret: here an HMAC is a hash of the address, and what is encrypted
// is its base64, so that no store holds an address as it was sent and what
// was encrypted can be read back. Every challenge has one code.
const code = "some-mailed-code";
const keys = {
  secret: async () => "some-secret",
  hmacCreate: async ({ message }) =>
    createHash("sha256").update(message).digest("hex"),
  encrypt: async ({ message }) => Buffer.from(message).toString("base64"),
  decrypt: async ({ message }) => Buffer.from(message, "base64").toString(),
};
Object.assign(issue, {
  ...keys,
  signer: async () => ({}),
  createJwt: async () => "some-challenge-token",
  randomIntOfLength: () => code,
});
for (const deps of [save, adding, recovering, enabling, owing, beginning, verifying])
  Object.assign(deps, keys);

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
      `${core}/group/commands/change_principals`,
      `${core}/group/commands/apply_principal`,
      `${core}/challenge/commands/issue`,
      `${core}/challenge/commands/issue-factor`,
      `${core}/challenge/commands/requests`,
      `${core}/challenge/commands/answer`,
      `${core}/challenge/commands/password`,
      `${core}/account/commands/register`,
      `${core}/account/commands/add-email`,
      `${core}/account/commands/set-password`,
      `${core}/account/commands/recover-password`,
      `${core}/account/commands/enable-email-factor`,
      `${core}/account/commands/disable-two-factor`,
      `${core}/account/commands/begin-authenticator`,
      `${core}/account/commands/confirm-authenticator`,
      `${core}/account/commands/verify-authenticator`,
      `${core}/account/commands/regenerate-recovery-codes`,
      `${system}/node/commands/register`,
      `${system}/node/commands/verify`,
      `${system}/key/commands/create`,
      `${system}/key/commands/revoke`,
      `${system}/connection/commands/open`,
      `${core}/session/commands/start`,
    ],
    facts: [
      `${system}/key/facts/state`,
      `${system}/key/facts/valid`,
      `${core}/scene/facts/deleted`,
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
// The group of that scene, as the command that owns a group's principals
// reads it.
const sceneGroup = (r) =>
  r.store("core.group").seed([
    {
      root: inNode.group.root,
      action: "set-admins",
      payload: { admins: [inNode.principal.root] },
    },
  ]);
// The node's scene, registered and finished, in that group.
const nodeScene = (r) =>
  r.store("core.scene").seed([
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
const verifiedNode = async (r) => {
  await sceneGroup(r);
  return r.store("system.node").seed([
    {
      root: node.root,
      action: "register",
      payload: { network: "some.node-network" },
    },
    {
      root: node.root,
      action: "complete",
      payload: { source: "some-register-event-hash", scene: inNode.scene },
    },
    { root: node.root, action: "verify", payload: { verified: "some-date" } },
  ]);
};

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
  // The key's own notice, and that of the group's record of the key.
  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "system.key"), ["create", "complete"]);
  // The key's place in the scene's group is written whole, by the group.
  assert.deepEqual(actions(r, "core.principal"), [
    "add-roles",
    "set-subject",
    "set-group-roles",
  ]);
});

test("key.create: two notices of one key both run its work for the first time", async () => {
  const r = await start();
  await sceneGroup(r);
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

  await r.settled();

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "system.key"), ["create", "complete"]);
  // Both runs ask for the key's place in the group, and it is written once.
  assert.deepEqual(actions(r, "core.principal"), [
    "add-roles",
    "set-subject",
    "set-group-roles",
  ]);
});

// The store reads a step by looking for each of its events on its own. A run
// that looks while another run commits the step can find one event and not
// the other. A step is committed whole, so the store looks again for what it
// missed before deciding (`@blossm/event-store-commit-step` from 0.0.3).
// Before that this run was refused with 409 as if the step had written
// something else, which is what a healthy `node.register` was once answered.
// The step that sets up a key's principal writes two events, so it is the
// one read here.
test("key.create: a run reads the principal's step while the other run is committing it", async () => {
  const r = await start();
  await sceneGroup(r);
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
  const principals = r.store("core.principal");
  const until = async (met) => {
    while (!met()) await new Promise(setImmediate);
  };
  // Each run looks three times: for the step's two events and for a third
  // that would make it another step. The first run's looks find nothing.
  // The second run's first look comes before the first run's commit, and
  // its other two after.
  let looks = 0;
  principals.before.find = async () => {
    if (++looks > 4) await until(() => principals.events().length);
  };
  principals.before.transaction = () => until(() => looks >= 4);

  const notices = await Promise.all([...r.notify(create), ...r.notify(create)]);
  await r.settled();

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "core.principal"), [
    "add-roles",
    "set-subject",
    "set-group-roles",
  ]);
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
// What founding a scene's group writes to the group's store: the record of
// its founder and its list of admins and network in one write, and then that
// the record is written to the founder.
const founded = [
  "set-principal-roles",
  "set-admins",
  "add-networks",
  "complete-principal-roles",
];
const oneScene = (r) => {
  assert.deepEqual(actions(r, "core.scene"), ["register", "complete"]);
  assert.deepEqual(actions(r, "core.principal"), ["set-group-roles"]);
  assert.deepEqual(actions(r, "core.group"), founded);
  assert.deepEqual(actions(r, "core.session"), ["start", "upgrade"]);
  return r.store("core.scene").events()[1].payload;
};

test("scene.register: the request and the notice both upgrade the session", async () => {
  const r = await start();
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await registerScene(r);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  // The scene's notice, and that of the group's record of its founder.
  assert.deepEqual(statuses(notices), [204, 204]);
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
  assert.deepEqual(statuses(notices), [204, 204]);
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
  assert.deepEqual(actions(r, "core.principal"), ["set-group-roles"]);
  assert.deepEqual(actions(r, "core.group"), founded);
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

  assert.deepEqual(statuses(notices), [204, 204, 204, 204]);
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
  assert.deepEqual(statuses(notices), [204, 204, 204]);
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

// A scene's work is run by its request and by its notice at one moment, and
// both ask the command that owns a group's principals for the same group.
// Both read that there is none. One makes it. The other loses the group's
// first number, reads again and finds the group as it asked for it, so
// neither run fails and nothing is written twice.
test("scene.register: two runs both find no group and ask for it at one moment: one makes it, and the other reads again and finds it made", async () => {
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
  r.store("core.group").before.transaction = rendezvous(2);

  const notices = await Promise.all([
    ...r.notify(register),
    ...r.notify(register),
  ]);
  await r.settled();

  assert.deepEqual(statuses(notices), [204, 204]);
  assert.deepEqual(actions(r, "core.group"), founded);
  assert.deepEqual(actions(r, "core.principal"), ["set-group-roles"]);
});

test("scene.delete: two deletes at one moment write one, and the other is answered as for a deleted scene", async () => {
  const r = await start();
  await sceneGroup(r);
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
    {
      root: node.root,
      action: "complete",
      payload: { source: "some-register-event-hash", scene: inNode.scene },
    },
  ]);
  r.store("system.node").before.transaction = rendezvous(2);
  const verify = () => r.request("verify.node.system", { context: inNode });

  const replies = await Promise.all([verify(), verify()]);

  assert.deepEqual(statuses(replies).sort(), [200, 202]);
  // Both are told the network the node was registered for, and nothing else.
  const [{ payload: registered }] = r.store("system.node").events();
  for (const { body } of replies) assert.deepEqual(body, { network: registered.network });
  assert.deepEqual(actions(r, "system.node"), [
    "register",
    "complete",
    "verify",
  ]);
  // A node already verified answers the same, and writes nothing more.
  const again = await verify();
  assert.deepEqual([again.statusCode, again.body], [200, { network: registered.network }]);
  assert.equal(actions(r, "system.node").length, 3);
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
// What the challenge store holds besides the counts: passwords tried and
// second proofs asked for, and those taken back.
const proofActions = (r) =>
  actions(r, "core.challenge").filter(
    (action) => !action.endsWith("request")
  );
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

test("challenge.password: a wrong password and an unknown username are refused alike, with only the tries held and then counted", async () => {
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
  // Each held a place, was counted among everyone's tries, and was then
  // counted for its caller.
  assert.deepEqual(
    actions(r, "core.challenge"),
    Array(2).fill(["reserve-request", "request", "commit-request"]).flat()
  );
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
  // And a role over something that is no group, which a merge hands over by
  // events of its own, numbered from the visitor's principal as it is read.
  await r.store("core.principal").seed([
    {
      root: visitor.principal.root,
      action: "add-roles",
      payload: {
        roles: [
          {
            id: "SomeOwnRole",
            subject: { root: "some-thing-root", domain: "thing", service: "core", network },
          },
        ],
      },
    },
  ]);
  return visitor;
};
// Who the scene's group lists as admins.
const adminsOf = async (r) => {
  const [{ payload }] = r.store("core.scene").events();
  return (await r.store("core.group").aggregate(payload.group.root)).state.admins;
};
// No role in a group is added to a principal or removed from one by an
// event of its own: each is written whole, by the group.
const noGroupRoleDeltas = (r) =>
  assert.deepEqual(
    r
      .store("core.principal")
      .events()
      .filter(({ headers }) => ["add-roles", "remove-roles"].includes(headers.action))
      .flatMap(({ payload }) => payload.roles)
      .filter(({ subject }) => subject.domain == "group"),
    []
  );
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
  assert.deepEqual(
    (await rolesOf(r, principal.root)).sort(),
    ["AccountAdmin", ...held].sort()
  );
  // The scene's group lists the account's principal where the visitor's was.
  assert.deepEqual(await adminsOf(r), [principal.root]);
  assert.deepEqual(proofActions(r), ["authenticate", "complete"]);
  // The role over what is no group is handed over by the merge's two
  // events, and the place in the group is moved by the group: its record of
  // each principal, written to each.
  assert.deepEqual(
    actions(r, "core.principal").slice(-4).sort(),
    ["add-roles", "remove-roles", "set-group-roles", "set-group-roles"]
  );
  noGroupRoleDeltas(r);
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
  // The visitor's place in the group is not moved either.
  assert.deepEqual(await adminsOf(r), [visitor.principal.root]);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);

  const reply = await saveWithPassword(r, visitor);
  await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual(await rolesOf(r, visitor.principal.root), []);
  assert.equal((await rolesOf(r, principal.root)).includes("SomeLaterRole"), true);
  assert.deepEqual(await adminsOf(r), [principal.root]);
  noGroupRoleDeltas(r);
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

// A mailed code's challenge carries the groups to move as a password's proof
// does, and its answer moves them the same way.
test("challenge.answer for a session that registered a scene: the request and the notice move its place in the scene's group to the account's principal once", async () => {
  const r = await start();
  const {
    body: { context: visitor },
  } = await registerScene(r);
  await r.settled();
  const [{ payload: scene }] = r.store("core.scene").events();
  await r.store("core.challenge").seed([
    {
      root: challenge.root,
      action: "issue",
      payload: {
        code: await hash("some-code"),
        expires: new Date(Date.now() + 60000).toISOString(),
        upgrade: { principal },
        claims,
        groupTransfers: [
          { group: scene.group, from: visitor.principal, to: principal },
        ],
      },
      context: visitor,
    },
  ]);
  r.store("core.group").before.transaction = rendezvous(2);

  const reply = await r.request("answer.challenge.core", {
    payload: { code: "some-code" },
    context: { ...visitor, challenge },
    claims,
  });
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.deepEqual(await adminsOf(r), [principal.root]);
  assert.deepEqual(await rolesOf(r, visitor.principal.root), []);
  assert.deepEqual((await rolesOf(r, principal.root)).sort(), [
    "GroupAdmin",
    "GroupMember",
  ]);
  // The founding, then one move: the group's record of each principal and
  // its list in one write, and each record written to its principal.
  assert.deepEqual(actions(r, "core.group").slice(founded.length).sort(), [
    "complete-principal-roles",
    "complete-principal-roles",
    "set-admins",
    "set-principal-roles",
    "set-principal-roles",
  ]);
  noGroupRoleDeltas(r);
});

test("key.create, then key.revoke twice: the key's place in the scene's group is written and taken away by the group, once each", async () => {
  const r = await start();
  await verifiedNode(r);
  const created = await r.request("create.key.system", {
    payload: { name: "some-name", roles: ["some-role"] },
    context: inNode,
    claims,
  });
  await r.settled();
  const [{ payload: key }] = r.store("system.key").events();
  const inGroup = async () =>
    ((await r.store("core.principal").aggregate(key.principal.root)).state.roles || [])
      .filter(({ subject }) => subject.root == inNode.group.root)
      .map(({ id }) => id);
  assert.deepEqual(await inGroup(), ["GroupMember"]);

  const revoke = () =>
    r.request("revoke.key.system", {
      root: created.body.root,
      context: inNode,
      claims,
    });
  assert.equal((await revoke()).statusCode, 202);
  await r.settled();
  assert.deepEqual(await inGroup(), []);
  const written = actions(r, "core.group");

  // Revoked again: the stored revocation is found finished, and nothing is
  // written anywhere.
  const everything = () => JSON.stringify(r.committedState());
  const stored = everything();
  assert.equal((await revoke()).statusCode, 204);
  const notices = await r.settled();
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
  assert.equal(everything(), stored);
  assert.deepEqual(actions(r, "core.group"), written);
  assert.deepEqual(actions(r, "system.key"), [
    "create",
    "complete",
    "revoke",
    "complete-revocation",
  ]);
  assert.deepEqual(
    actions(r, "core.principal").filter((action) => action == "set-group-roles").length,
    2
  );
  noGroupRoleDeltas(r);
});

// What a revoked key held is taken away for its stored `revoke` event, as a
// key's principal is set up for its `create` event: step by step, each kept
// once, by the request and by the event's notice.
const madeKey = async () => {
  const r = await start();
  await verifiedNode(r);
  await nodeScene(r);
  const created = await r.request("create.key.system", {
    payload: { name: "some-name", roles: ["NodeNetwork"] },
    context: inNode,
    claims,
  });
  const earlier = (await r.settled()).length;
  const [{ payload: key }] = r.store("system.key").events();
  const roles = async () =>
    (
      (await r.store("core.principal").aggregate(key.principal.root)).state.roles || []
    ).map(({ id }) => id);
  return {
    r,
    key,
    // The notices sent since the key was made, each once it is answered.
    settled: async () => (await r.settled()).slice(earlier),
    roles,
    revoke: () =>
      r.request("revoke.key.system", {
        root: created.body.root,
        context: inNode,
        claims,
      }),
    // What the key's root and secret, or a token that names the key, are
    // good for: a session for the node's network.
    authenticates: async () =>
      (
        await r.request("start.session.core", {
          payload: { device: { type: "desktop", platform: "browser", agent: "some-agent" } },
          context: {
            network: key.network,
            key: { root: created.body.root, service: "core", network },
          },
        })
      ).statusCode,
    revocation: () =>
      r.store("system.key").events().find(({ headers }) => headers.action == "revoke"),
    count: (name, action) =>
      actions(r, name).filter((written) => written == action).length,
  };
};
const cleaned = ["create", "complete", "revoke", "complete-revocation"];

test("key.revoke: the request and the notice both take away what the key held", async () => {
  const { r, roles, revoke, count, settled } = await madeKey();
  assert.deepEqual((await roles()).sort(), ["GroupMember", "NodeNetwork"]);
  r.store("core.principal").before.transaction = rendezvous(2);

  const reply = await revoke();
  const notices = await settled();

  assert.equal(reply.statusCode, 202);
  assert.ok(notices.length);
  assert.deepEqual(statuses(notices), notices.map(() => 204));
  assert.deepEqual(actions(r, "system.key"), cleaned);
  assert.deepEqual(await roles(), []);
  // Each is written once, whoever got there first.
  assert.equal(count("core.principal", "remove-roles"), 1);
  assert.equal(count("core.principal", "set-group-roles"), 2);
  noGroupRoleDeltas(r);
});

test("key.revoke: a notice sent again, and twice at one moment, writes nothing", async () => {
  const { r, revoke, revocation } = await madeKey();
  assert.equal((await revoke()).statusCode, 202);
  await r.settled();
  const stored = JSON.stringify(r.committedState());

  const again = await Promise.all([
    ...r.notify(revocation()),
    ...r.notify(revocation()),
  ]);
  await r.settled();

  assert.deepEqual(statuses(again), again.map(() => 204));
  assert.equal(JSON.stringify(r.committedState()), stored);
});

// A stop after each thing the revocation writes: the store or command the
// next one needs is not reached, by the request or by the notice. The key
// is revoked all the same, and what is left is done by whichever comes
// next: the notice sent again, or the request made again.
for (const [stopped, down, left] of [
  [
    "before the key's role over the node is taken away",
    (r) => r.store("core.principal"),
    ["GroupMember", "NodeNetwork"],
  ],
  [
    "before its place in the group is taken away",
    (r) => r.store("core.group"),
    ["GroupMember"],
  ],
  [
    "before the revocation is stored as finished",
    (r) => r.store("system.key"),
    [],
  ],
])
  for (const repair of ["the notice sent again", "the request made again"])
    test(`key.revoke: stopped ${stopped}, the key authenticates nothing, and ${repair} finishes it`, async () => {
      const { r, roles, revoke, authenticates, revocation, count, settled } =
        await madeKey();
      assert.equal(await authenticates(), 202);
      // From the moment the revocation is stored.
      const unreachable = new Error("not reached");
      down(r).before.transaction = async () => {
        if (revocation()) throw unreachable;
      };

      const reply = await revoke();
      const notices = await settled();

      // Neither is told it is done, so the revocation's notice is sent
      // again. A notice of what the group wrote by then is answered 204.
      assert.equal(reply.error, unreachable);
      assert.deepEqual(statuses(notices).filter((status) => status != 204), [503]);
      assert.deepEqual(actions(r, "system.key"), cleaned.slice(0, 3));
      assert.deepEqual((await roles()).sort(), left);
      // The key is refused at once, before what it held is taken away.
      assert.equal(await authenticates(), 401);

      delete down(r).before.transaction;
      if (repair == "the notice sent again")
        assert.deepEqual(statuses(await Promise.all(r.notify(revocation()))), [204]);
      else assert.equal((await revoke()).statusCode, 204);
      await r.settled();

      assert.deepEqual(actions(r, "system.key"), cleaned);
      assert.deepEqual(await roles(), []);
      assert.equal(count("system.key", "revoke"), 1);
      assert.equal(count("core.principal", "remove-roles"), 1);
      assert.equal(count("core.principal", "set-group-roles"), 2);
      noGroupRoleDeltas(r);
      assert.equal(await authenticates(), 401);
    });

test("key.revoke: two requests at one moment revoke the key once, and the one refused finishes by asking again", async () => {
  const { r, roles, revoke, count } = await madeKey();
  r.store("system.key").before.transaction = rendezvous(2);

  const replies = await Promise.all([revoke(), revoke()]);
  await r.settled();

  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  assert.equal((await revoke()).statusCode, 204);
  assert.deepEqual(actions(r, "system.key"), cleaned);
  assert.deepEqual(await roles(), []);
  assert.equal(count("core.principal", "remove-roles"), 1);
});

// Nothing overlaps here: one key's life, with every command and both key
// facts run for real. A gateway is not: the context it makes of a key's root
// and secret is written out below, as `@blossm/key-claims` builds it.
test("session.start: a connection and the sessions that come from it start sessions for its network until its key is revoked", async () => {
  const r = await start();
  await verifiedNode(r);
  await nodeScene(r);
  const created = await r.request("create.key.system", {
    payload: { name: "some-name", roles: ["some-role"] },
    context: inNode,
    claims,
  });
  await r.settled();
  const [{ payload: key }] = r.store("system.key").events();

  const opened = await r.request("open.connection.system", {
    context: {
      network: key.network,
      key: { root: created.body.root, service: "core", network },
      principal: key.principal,
      scene: key.scene,
      node,
    },
    claims,
  });
  assert.equal(opened.statusCode, 200);
  const connection = connections.at(-1);
  assert.equal(connection.key.root, created.body.root);
  assert.ok(connection.connection.root);

  const begin = (context) =>
    r.request("start.session.core", {
      payload: { device: { type: "desktop", platform: "browser", agent: "some-agent" } },
      context,
    });
  const sessions = () =>
    actions(r, "core.session").filter((action) => action == "start").length;
  const before = sessions();

  // The connection starts a session for the node's network.
  const started = await begin(connection);
  assert.equal(started.statusCode, 202);
  assert.equal(started.body.context.network, "some.node-network");
  assert.equal(started.body.accessToken, "some-session-token");
  assert.equal(started.body.tokenType, "Bearer");
  assert.equal(started.body.expiresIn, 900);
  assert.equal(started.body._tokens.length, 1);
  assert.equal(started.body._tokens[0].network, "some.node-network");
  assert.equal(started.body._tokens[0].type, "refresh");
  assert.equal(started.body._tokens[0].sameSite, "strict");
  assert.match(started.body._tokens[0].value, /^s_/);
  assert.equal(sessions(), before + 1);

  // The session's token names the key's root as its origin and nothing else
  // of the key or the connection, and starts another session for the network.
  const derived = started.body.context;
  assert.deepEqual(Object.keys(derived).sort(), ["device", "network", "origin", "session"]);
  assert.deepEqual(derived.origin, { root: created.body.root });
  const again = await begin(derived);
  assert.equal(again.statusCode, 202);
  assert.deepEqual(again.body.context.origin, derived.origin);
  // The origin stays through a sign-in: `session.access` signs the context
  // it is sent, here the session's with a principal of its own.
  const founder = { root: "some-founder-root", service: "core", network };
  await r.request("upgrade.session.core", {
    payload: { principal: founder },
    context: derived,
    claims,
  });
  const signedIn = await r.request("access.session.core", {
    context: { ...derived, principal: founder },
    claims,
  });
  assert.equal(signedIn.statusCode, 200);
  assert.deepEqual(signedIn.body.context.origin, derived.origin);
  assert.equal((await begin(signedIn.body.context)).statusCode, 202);
  // A token for the node's network that names no key lends nothing.
  const unbound = await begin({ network: "some.node-network", session: derived.session });
  assert.equal(unbound.statusCode, 401);
  assert.equal(sessions(), before + 3);

  // A key that was never made starts nothing, whatever else the context holds.
  const unknown = await begin({
    ...connection,
    key: { ...connection.key, root: "some-other-key-root" },
  });
  assert.equal(unknown.statusCode, 401);
  // Nor does a key with no root.
  assert.equal((await begin({ ...connection, key: {} })).statusCode, 401);
  assert.equal(
    (await begin({ ...derived, origin: { root: "some-other-key-root" } })).statusCode,
    401
  );
  assert.equal(sessions(), before + 3);

  const revoked = await r.request("revoke.key.system", {
    root: created.body.root,
    context: inNode,
    claims,
  });
  assert.equal(revoked.statusCode, 202);

  // The same connection, at once: refused as the unknown key was, and no
  // session is written.
  const refused = await begin(connection);
  assert.equal(refused.statusCode, 401);
  assert.deepEqual(refused.error.toJSON(), {
    statusCode: 401,
    code: "InvalidCredentials",
    message: "This key isn't valid.",
    info: {},
  });
  assert.deepEqual(unknown.error.toJSON(), refused.error.toJSON());
  // So are the sessions that came from it, signed in or not, and the token
  // that names no key.
  for (const context of [derived, again.body.context, signedIn.body.context])
    assert.deepEqual((await begin(context)).error.toJSON(), refused.error.toJSON());
  assert.deepEqual(unbound.error.toJSON(), refused.error.toJSON());
  assert.equal(sessions(), before + 3);

  // A start with no token, and one from a session on this network, go on as
  // before, and neither is given an origin.
  for (const context of [undefined, { network, session }]) {
    const own = await begin(context);
    assert.equal(own.statusCode, 202);
    assert.deepEqual(Object.keys(own.body.context).sort(), ["device", "network", "session"]);
    assert.equal(own.body.context.network, network);
  }
  assert.equal(sessions(), before + 5);
  await r.settled();
});

test("session.start: a key's connection and its sessions start nothing once the node's scene is deleted, or the key is put out of its group", async () => {
  for (const end of [
    // The scene's admin deletes it.
    (r) =>
      r.request("delete.scene.core", {
        payload: { scene: inNode.scene },
        context: inNode,
      }),
    // The scene's admin puts the key's principal out of the group.
    (r, key) =>
      r.request("change-principals.group.core", {
        root: inNode.group.root,
        options: { operation: "set", principals: [{ ...key.principal, roles: [] }] },
        context: inNode,
        claims,
      }),
  ]) {
    const r = await start();
    await verifiedNode(r);
    await nodeScene(r);
    const created = await r.request("create.key.system", {
      payload: { name: "some-name", roles: ["some-role"] },
      context: inNode,
      claims,
    });
    await r.settled();
    const [{ payload: key }] = r.store("system.key").events();
    const asKey = { key: { root: created.body.root, service: "core", network } };
    // What a gateway reads for a key's root and secret, and for a token that
    // names a key.
    const begin = () =>
      r.request("start.session.core", {
        payload: { device: { type: "desktop", platform: "browser", agent: "some-agent" } },
        context: { network: key.network, ...asKey },
      });
    const started = await begin();
    assert.equal(started.statusCode, 202);
    const derived = started.body.context;

    assert.equal((await end(r, key)).statusCode, 202);
    await r.settled();

    // At once, with the key never revoked: its connection and the session
    // it started are refused as a revoked key's are.
    assert.ok(!actions(r, "system.key").includes("revoke"));
    for (const context of [{ network: key.network, ...asKey }, derived]) {
      const refused = await r.request("start.session.core", {
        payload: { device: { type: "desktop", platform: "browser", agent: "some-agent" } },
        context,
      });
      assert.deepEqual(refused.error.toJSON(), {
        statusCode: 401,
        code: "InvalidCredentials",
        message: "This key isn't valid.",
        info: {},
      });
    }
  }
});

// `key.valid` as its gateway route asks it: with the context of the token
// the caller holds, whatever root and query the caller sent. The route asks
// for no token, so a request with none, or with one that is not good, comes
// with no context at all.
const asked = (r, context, sent = {}) => r.fact("valid.key.system", { context, ...sent });
const stands = { statusCode: 200, body: { valid: true } };
const gone = { statusCode: 200, body: { valid: false } };
// A session the key's connection started for the node's network, as the
// node's visitor holds it.
const visitorOf = async (r, root, key) =>
  (
    await r.request("start.session.core", {
      payload: { device: { type: "desktop", platform: "browser", agent: "some-agent" } },
      context: { network: key.network, key: { root, service: "system", network } },
    })
  ).body.context;

test("key.valid: a session of another network is told whether the key it came from stands, and nothing of any other key", async () => {
  const { r, key, revoke } = await madeKey();
  const root = r.store("system.key").events()[0].headers.root;
  const visitor = await visitorOf(r, root, key);
  assert.deepEqual(visitor.origin, { root });
  assert.equal(visitor.network, "some.node-network");

  // The whole answer is the one word, signed in or not.
  assert.deepEqual(await asked(r, visitor), stands);
  assert.deepEqual(
    await asked(r, { ...visitor, principal: { root: "some-founder-root", service: "core", network } }),
    stands
  );

  // A second key of the same node, and its own visitor.
  const second = await r.request("create.key.system", {
    payload: { name: "some-other-name", roles: ["NodeNetwork"] },
    context: inNode,
    claims,
  });
  await r.settled();
  const other = await visitorOf(r, second.body.root, key);
  assert.deepEqual(await asked(r, other), stands);

  // A connection token carrying `key` with no `origin` is validated too.
  assert.deepEqual(
    await asked(r, { network: key.network, key: { root, service: "system", network } }),
    stands
  );

  // Naming a good key anywhere but in the token's origin or key asks about no
  // key: in the path, in the query, with no token, with a session of this
  // network, and with an origin that is not a reference.
  const named = {
    root,
    query: { root, key: { root }, origin: { root }, context: { origin: { root } } },
  };
  for (const context of [
    undefined,
    {},
    { network, session },
    { network: key.network, session: visitor.session },
    { ...visitor, origin: root },
    { ...visitor, origin: [root] },
    { ...visitor, origin: {} },
    { ...visitor, origin: { root: { root } } },
    { ...visitor, origin: { root: "some-key-that-was-never-made" } },
  ])
    assert.deepEqual(await asked(r, context, named), gone);

  assert.equal((await revoke()).statusCode, 202);

  // At once, and with nothing more than for a key that was never made.
  assert.deepEqual(await asked(r, visitor), gone);
  // The other key's visitor cannot be made to ask about the revoked one, nor
  // the revoked key's visitor about the good one.
  assert.deepEqual(await asked(r, other, named), stands);
  assert.deepEqual(
    await asked(r, visitor, {
      root: second.body.root,
      query: { root: second.body.root, origin: { root: second.body.root } },
    }),
    gone
  );
  await r.settled();

  // The key's store out of reach is no answer: the request fails, and is
  // not taken for a key that is gone or one that stands.
  r.store("system.key").aggregate = async () => {
    throw Object.assign(new Error("some-outage"), { statusCode: 500 });
  };
  const failed = await asked(r, other);
  assert.equal(failed.statusCode, 500);
  assert.equal(failed.body, undefined);
  // A request that names no origin reads nothing, and is still answered.
  assert.deepEqual(await asked(r, undefined, named), gone);
});

test("key.valid: the answer is no once the node's scene is deleted, or the key is put out of its group", async () => {
  for (const end of [
    (r) => r.request("delete.scene.core", { payload: { scene: inNode.scene }, context: inNode }),
    (r, key) =>
      r.request("change-principals.group.core", {
        root: inNode.group.root,
        options: { operation: "set", principals: [{ ...key.principal, roles: [] }] },
        context: inNode,
        claims,
      }),
  ]) {
    const { r, key } = await madeKey();
    const visitor = await visitorOf(r, r.store("system.key").events()[0].headers.root, key);
    assert.deepEqual(await asked(r, visitor), stands);
    assert.equal((await end(r, key)).statusCode, 202);
    await r.settled();
    assert.ok(!actions(r, "system.key").includes("revoke"));
    assert.deepEqual(await asked(r, visitor), gone);
  }
});

// Emails. A session is saved to one, an account is given one, and a password
// is replaced through one, each by a code that `challenge.issue` makes and
// `challenge.answer` takes. Both are run for real, with the stand-ins for
// keys above.
const address = "some@email.com";
const saveEmail = (r, from = context, email = address) =>
  r.request("save.session.core", { payload: { email }, context: from, claims });
// The answer to the challenge a reply names, from the session it was made for.
const answerTo = (r, reply, from = context, sent = code) =>
  r.request("answer.challenge.core", {
    payload: { code: sent },
    context: { ...from, challenge: reply.body.receipt.challenge },
    claims,
  });
const accountEvents = (r, action) =>
  r
    .store("core.account")
    .events()
    .filter(({ headers }) => headers.action == action);
// How each answer's work ended, in the order it was stored.
const outcomes = (r) =>
  r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.action == "complete")
    .map(({ payload }) => payload.outcome);
const done = (notices) =>
  assert.deepEqual(
    statuses(notices),
    notices.map(() => 204)
  );
// No store holds the address, a code or a password as it was sent.
const nothingPlain = (r, ...secrets) => {
  const stored = JSON.stringify(
    ["account", "challenge", "principal", "session"].map((domain) =>
      r.store(`core.${domain}`).events()
    )
  );
  for (const secret of [address, code, ...secrets])
    assert(!stored.includes(secret), "something is stored as it was sent");
};

test("two sessions sign up with one new email and both codes are answered at one moment: one account is registered, one session is given it, and the other is told to ask again and then signs in to it", async () => {
  const r = await start();
  await r.store("core.session").seed([{ root: other.root, action: "start" }]);
  const second = { ...context, session: other };
  const saved = [await saveEmail(r), await saveEmail(r, second)];
  assert.deepEqual(statuses(saved), [202, 202]);
  // Neither says anything of the address, and neither has registered it.
  assert.deepEqual(Object.keys(saved[0].body), Object.keys(saved[1].body));
  assert.deepEqual(accountEvents(r, "register"), []);
  // Both answers' requests and both their notices get to the account
  // store before any of the four has written.
  r.store("core.account").before.transaction = rendezvous(4);

  const answered = await Promise.all([
    answerTo(r, saved[0]),
    answerTo(r, saved[1], second),
  ]);
  done(await r.settled());

  assert.deepEqual(statuses(answered).sort(), [202, 409]);
  const [registered] = accountEvents(r, "register");
  assert.equal(accountEvents(r, "register").length, 1);
  assert.equal(registered.headers.number, 0);
  assert.deepEqual(outcomes(r).sort(), ["completed", "identity-taken"]);
  // Only the winner's principal was made the account's, and only its
  // session was given the account.
  assert.deepEqual(actions(r, "core.principal"), ["add-roles", "set-subject"]);
  assert.deepEqual(actions(r, "core.session"), ["start", "start", "upgrade"]);
  const won = answered.findIndex(({ statusCode }) => statusCode == 202);
  const account = { root: registered.headers.root, service: "core", network };
  assert.deepEqual(answered[won].body.context.account, account);
  assert.deepEqual(answered[1 - won].error.toJSON().info, {
    reason: "email-unavailable",
  });

  // The other asks for a new code, and is signed in to the one account.
  const loser = won ? context : second;
  const again = await answerTo(r, await saveEmail(r, loser), loser);
  done(await r.settled());

  assert.equal(again.statusCode, 202);
  assert.deepEqual(again.body.context.account, account);
  assert.equal(accountEvents(r, "register").length, 1);
  nothingPlain(r);
});

// A second username account, held by the other session.
const otherAccount = { root: "some-other-account-root", service: "core", network };
const otherPrincipal = { ...principal, root: "some-other-principal-root" };
const alsoRegistered = (r) =>
  r.store("core.account").seed([
    {
      root: otherAccount.root,
      action: "register-username",
      payload: {
        username: "some-other-username",
        password: hashed,
        account: otherAccount,
        principal: otherPrincipal,
        initiator: "some-other-session-hash",
      },
    },
    {
      root: otherAccount.root,
      action: "complete",
      payload: { source: "some-other-register-event-hash", outcome: "registered" },
    },
  ]);
const mine = { ...context, account: usernameAccount, principal };
const theirs = {
  ...context,
  session: other,
  account: otherAccount,
  principal: otherPrincipal,
};
const addEmail = (r, from = mine, email = address) =>
  r.request("add-email.account.core", { payload: { email }, context: from, claims });
const emailOf = async (r, account) =>
  (await r.store("core.account").aggregate(account.root)).state.emailClaim;

test("account.add-email: nothing is the account's until the code is answered, and the request and the notice of the answer then write the claim and the address once", async () => {
  const r = await start();
  await registered(r);
  const asked = await addEmail(r);
  assert.equal(asked.statusCode, 202);
  assert.deepEqual(Object.keys(asked.body).sort(), ["_tokens", "receipt"]);
  assert.deepEqual(accountActions(r), ["register-username", "complete"]);
  // The mail says what the code does.
  const [{ payload: issued }] = r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.action == "issue");
  assert.equal(
    JSON.parse(Buffer.from(issued.delivery, "base64").toString()).subject,
    `Your code to add this email to an account on ${network}`
  );
  r.store("core.account").before.transaction = rendezvous(2);

  const reply = await answerTo(r, asked, mine);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(statuses(notices), [204]);
  assert.deepEqual(accountActions(r), [
    "register-username",
    "complete",
    "claim-email",
    "set-email",
  ]);
  const [claim] = accountEvents(r, "claim-email");
  assert.equal(claim.headers.number, 0);
  assert.deepEqual(claim.payload.account, usernameAccount);
  assert.equal((await emailOf(r, usernameAccount)).root, claim.headers.root);
  // The session had the account already: it is given nothing.
  assert.deepEqual(actions(r, "core.session"), ["start", "start"]);
  // Asked for again, it is the account's already.
  assert.equal((await addEmail(r)).statusCode, 204);
  nothingPlain(r);
});

test("account.add-email: two accounts answer for one address at one moment, and one is given it while the other is refused with neither event written", async () => {
  const r = await start();
  await registered(r);
  await alsoRegistered(r);
  const asked = [await addEmail(r, mine), await addEmail(r, theirs)];
  assert.deepEqual(statuses(asked), [202, 202]);
  // Both answers' requests and both their notices get to the account
  // store before any of the four has written.
  r.store("core.account").before.transaction = rendezvous(4);

  const answered = await Promise.all([
    answerTo(r, asked[0], mine),
    answerTo(r, asked[1], theirs),
  ]);
  done(await r.settled());

  assert.deepEqual(statuses(answered).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).sort(), ["completed", "identity-taken"]);
  assert.equal(accountEvents(r, "claim-email").length, 1);
  assert.equal(accountEvents(r, "set-email").length, 1);
  const won = answered.findIndex(({ statusCode }) => statusCode == 202);
  const [winner, loser] = won ? [theirs, mine] : [mine, theirs];
  assert.deepEqual(answered[1 - won].error.toJSON().info, {
    reason: "email-unavailable",
  });
  assert(!JSON.stringify(answered[1 - won].error).includes(address));
  assert.deepEqual(
    accountEvents(r, "claim-email")[0].payload.account,
    winner.account
  );
  assert.equal(await emailOf(r, loser.account), undefined);

  // Asked again, the loser is answered the same each time, and afterwards
  // the request itself is refused.
  const again = await answerTo(r, asked[1 - won], loser);
  assert.deepEqual(again.error.toJSON().info, { reason: "email-unavailable" });
  const later = await addEmail(r, loser);
  assert.equal(later.statusCode, 409);
  assert.deepEqual(later.error.toJSON().info, { reason: "email-unavailable" });
  assert.equal((await addEmail(r, winner)).statusCode, 204);
});

test("account.add-email: two addresses are answered for one account at one moment, and the account is given one while the other stays free", async () => {
  const r = await start();
  await registered(r);
  const asked = [
    await addEmail(r, mine),
    await addEmail(r, mine, "some-other@email.com"),
  ];
  assert.deepEqual(statuses(asked), [202, 202]);
  // Both answers' requests and both their notices get to the account
  // store before any of the four has written.
  r.store("core.account").before.transaction = rendezvous(4);

  const answered = await Promise.all(asked.map((reply) => answerTo(r, reply, mine)));
  done(await r.settled());

  assert.deepEqual(statuses(answered).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).sort(), ["completed", "stale-account"]);
  const lost = answered.find(({ statusCode }) => statusCode == 409);
  assert.deepEqual(lost.error.toJSON().info, { reason: "stale-account" });
  // One address is the account's, and the other is nobody's: neither of the
  // loser's events was written.
  assert.equal(accountEvents(r, "claim-email").length, 1);
  assert.equal(accountEvents(r, "set-email").length, 1);
  assert.equal(
    (await emailOf(r, usernameAccount)).root,
    accountEvents(r, "claim-email")[0].headers.root
  );
  // The account keeps the one it has.
  const both = await Promise.all([
    addEmail(r, mine),
    addEmail(r, mine, "some-other@email.com"),
  ]);
  assert.deepEqual(statuses(both).sort(), [204, 409]);
});

test("an email added to a username account signs a session in to that account, where before it would have registered an account of its own", async () => {
  const r = await start();
  await registered(r);
  // A registered account's principal has its first role.
  await r.store("core.principal").seed([
    {
      root: principal.root,
      action: "add-roles",
      payload: { roles: [{ id: "AccountAdmin", subject: usernameAccount }] },
    },
  ]);
  // Before: the address is nobody's, so its challenge carries a new account.
  const before = await saveEmail(r);
  const carried = (reply) =>
    r
      .store("core.challenge")
      .events()
      .find(({ headers }) => headers.root == reply.body.receipt.challenge.root)
      .payload;
  assert.deepEqual(
    carried(before).events.map(({ action }) => action),
    ["register", "add-roles", "set-subject"]
  );

  const asked = await addEmail(r, { ...mine, session: other });
  await answerTo(r, asked, { ...mine, session: other });
  await r.settled();

  // After: the same request is answered the same, and its challenge gives
  // the session the username's account.
  const after = await saveEmail(r);
  assert.equal(after.statusCode, before.statusCode);
  assert.deepEqual(Object.keys(after.body), Object.keys(before.body));
  assert.deepEqual(carried(after).upgrade, { account: usernameAccount, principal });
  const reply = await answerTo(r, after);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, {
    ...signedIn,
    challenge: after.body.receipt.challenge,
  });
  assert.deepEqual((await held(r)).account, usernameAccount);

  // The challenge from before is now out of date: the address has an
  // account, so the one it carried is refused and nothing is registered.
  const late = await answerTo(r, before);
  done(await r.settled());
  assert.deepEqual(late.error.toJSON().info, { reason: "email-unavailable" });
  assert.deepEqual(accountEvents(r, "register"), []);
});

test("account.add-email: an account that asks about addresses is answered five times in fifteen minutes, sent at one moment or not, and then refused the same whatever the address", async () => {
  const r = await start();
  await registered(r);
  await alsoRegistered(r);
  await answerTo(r, await addEmail(r, theirs), theirs);
  await r.settled();
  const free = "some-free@email.com";
  // From an address of its own, so that it is counted apart from the other
  // account's request above.
  const probe = (r, from, email) =>
    r.request("add-email.account.core", {
      payload: { email },
      context: from,
      claims,
      callerHmac: "7".repeat(64),
    });

  // Five at one moment, taken and free: each is counted, none lost.
  const asked = await Promise.all(
    [address, free, address, free, address].map((email) => probe(r, mine, email))
  );
  assert.deepEqual(statuses(asked), [409, 202, 409, 202, 409]);
  assert.deepEqual(
    asked.filter(({ error }) => error).map(({ error }) => error.toJSON().info),
    Array(3).fill({ reason: "email-unavailable" })
  );

  const sixth = [await probe(r, mine, address), await probe(r, mine, free)];
  assert.deepEqual(statuses(sixth), [409, 409]);
  assert.deepEqual(sixth[0].error.toJSON().info, { reason: "requests" });
  assert.equal(sixth[1].error.message, sixth[0].error.message);
  assert.deepEqual(sixth[1].error.toJSON().info, sixth[0].error.toJSON().info);
  // The account that has the address is still told so, uncounted.
  assert.equal((await addEmail(r, theirs)).statusCode, 204);
});

// The username account with an email, as an answered `add-email` leaves it.
const withEmail = async (r) => {
  await registered(r);
  const from = { ...mine, session: other };
  await answerTo(r, await addEmail(r, from), from);
  await r.settled();
};
const recover = (r, username = "some-username", from = context) =>
  r.request("recover-password.account.core", {
    payload: { username, newPassword: "some-new-password" },
    context: from,
    claims,
  });

test("account.recover-password: the request and the notice of the answer replace the password once, and the session is signed in", async () => {
  const r = await start();
  await withEmail(r);
  const asked = await recover(r);
  assert.equal(asked.statusCode, 202);
  // Nothing is replaced before the code is answered.
  assert.deepEqual(accountEvents(r, "set-password"), []);
  r.store("core.account").before.transaction = rendezvous(2);

  const reply = await answerTo(r, asked);
  const notices = await r.settled();

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, {
    ...signedIn,
    challenge: asked.body.receipt.challenge,
  });
  // Both answers' notices, the one that added the email among them.
  assert.deepEqual(statuses(notices), [204, 204]);
  assert.equal(accountEvents(r, "set-password").length, 1);
  const { state } = await r.store("core.account").aggregate(usernameAccount.root);
  assert(await compare("some-new-password", state.password));
  assert(!(await compare("some-password", state.password)));
  // The address it was given stays.
  assert(state.emailClaim && state.emailEncrypted);
  assert.deepEqual((await held(r)).account, usernameAccount);
  nothingPlain(r, "some-new-password");
});

test("account.recover-password: two recoveries of one account are answered at one moment, and one replaces the password while the other is refused", async () => {
  const r = await start();
  await withEmail(r);
  const asked = [await recover(r), await recover(r)];
  // Both answers' requests and both their notices get to the account
  // store before any of the four has written.
  r.store("core.account").before.transaction = rendezvous(4);

  const answered = await Promise.all(asked.map((reply) => answerTo(r, reply)));
  done(await r.settled());

  assert.deepEqual(statuses(answered).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).slice(-2).sort(), ["completed", "stale-account"]);
  assert.equal(accountEvents(r, "set-password").length, 1);
});

test("account.recover-password: a username nobody has, an account with no email and one with an email are answered with the same status and body, counted alike, and their codes refused alike", async () => {
  const r = await start();
  await withEmail(r);
  // A second username account, with no email, on the root worked out from
  // its name.
  const plain = { ...usernameAccount, root: "595802cd-735f-445d-b8a2-f33a65be975b" };
  await r.store("core.account").seed([
    {
      root: plain.root,
      action: "register-username",
      payload: {
        username: "some-plain-username",
        password: hashed,
        account: plain,
        principal: otherPrincipal,
        initiator: "some-other-session-hash",
      },
    },
    {
      root: plain.root,
      action: "complete",
      payload: { source: "some-plain-register-event-hash", outcome: "registered" },
    },
  ]);
  const usernames = ["some-username", "some-plain-username", "some-unknown-username"];

  // What is answered, with the challenge's own root left out: every
  // challenge has a root of its own.
  const shape = ({ statusCode, body, error }) =>
    error
      ? { statusCode, info: error.toJSON().info, message: error.message }
      : {
          statusCode,
          body: {
            ...body,
            receipt: { challenge: { ...body.receipt.challenge, root: "a root" } },
          },
        };
  const first = [];
  for (const username of usernames) first.push(await recover(r, username));

  assert.equal(first[0].statusCode, 202);
  assert.deepEqual(first[0].body.message, "If this account has a recovery email, a code was sent.");
  assert.deepEqual(shape(first[1]), shape(first[0]));
  assert.deepEqual(shape(first[2]), shape(first[0]));
  assert.equal(
    new Set(first.map(({ body }) => body.receipt.challenge.root)).size,
    3
  );

  // Only the account with an email is mailed, and only its challenge
  // carries anything.
  const issued = first.map(({ body }) =>
    r
      .store("core.challenge")
      .events()
      .find(({ headers }) => headers.root == body.receipt.challenge.root)
  );
  assert.deepEqual(
    issued.map(({ payload }) => [Boolean(payload.delivery), Boolean(payload.events)]),
    [
      [true, true],
      [false, false],
      [false, false],
    ]
  );
  const mailed = JSON.parse(
    Buffer.from(issued[0].payload.delivery, "base64").toString()
  );
  assert.equal(mailed.to, address);
  // The mail says what the code does.
  assert.equal(mailed.subject, `Your password reset code for ${network}`);

  // A wrong code is refused alike for each.
  const wrong = [];
  for (const reply of first)
    wrong.push(await answerTo(r, reply, context, "some-wrong-code"));
  assert.equal(wrong[0].error.toJSON().info.reason, "wrong");
  assert.deepEqual(shape(wrong[1]), shape(wrong[0]));
  assert.deepEqual(shape(wrong[2]), shape(wrong[0]));

  // Each is let through four more times, and refused the sixth alike.
  for (const username of usernames) {
    for (let asked = 2; asked <= 5; asked++)
      assert.equal((await recover(r, username)).statusCode, 202);
  }
  const sixth = [];
  for (const username of usernames) sixth.push(await recover(r, username));
  assert.equal(sixth[0].statusCode, 409);
  assert.equal(sixth[0].error.toJSON().info.reason, "requests");
  assert.deepEqual(shape(sixth[1]), shape(sixth[0]));
  assert.deepEqual(shape(sixth[2]), shape(sixth[0]));
  // No account's password changed.
  assert.deepEqual(accountEvents(r, "set-password"), []);
});

// A second proof. An account that asks for one is signed in to with its
// password and then a code mailed to its address, or with a code and then
// its password. `challenge.issue-factor` makes the second challenge, and all
// of it is run for real.
const factorOn = { twoFactor: { method: "email", enabled: true } };
// The username account with an email and its second proof on, as an
// answered `enable-email-factor` leaves it.
const withFactor = async (r) => {
  await withEmail(r);
  // A registered account's principal has its first role.
  await r.store("core.principal").seed([
    {
      root: principal.root,
      action: "add-roles",
      payload: { roles: [{ id: "AccountAdmin", subject: usernameAccount }] },
    },
  ]);
  await r
    .store("core.account")
    .seed([
      { root: usernameAccount.root, action: "enable-two-factor", payload: factorOn },
    ]);
};
const twoFactorOf = async (r) =>
  (await r.store("core.account").aggregate(usernameAccount.root)).state.twoFactor;
// The challenges issued, in order, and the address each is mailed to.
const issues = (r) =>
  r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.action == "issue");
const mailedTo = ({ payload }) =>
  payload.delivery &&
  JSON.parse(Buffer.from(payload.delivery, "base64").toString()).to;
// An answer with a password, to the challenge a reply names.
const answerWithPassword = (r, reply, password = "some-password") =>
  r.request("answer.challenge.core", {
    payload: { password },
    context: { ...context, challenge: reply.body.receipt.challenge },
    claims,
  });
// A first proof's answer: where the second challenge is, how it is answered
// and a token for answering it, and nothing that signs anyone in.
const owes = (reply, method) => {
  assert.equal(reply.statusCode, 202);
  assert.deepEqual(Object.keys(reply.body).sort(), [
    "_tokens",
    "receipt",
    "required",
  ]);
  assert.deepEqual(Object.keys(reply.body.receipt), ["challenge"]);
  assert.deepEqual(reply.body.required, { method });
  assert.deepEqual(
    reply.body._tokens.map(({ type }) => type),
    ["challenge"]
  );
};

test("a username and password for an account that asks for a second proof: the password gives the session nothing, and the request and the notice of the mailed code's answer then give it the account once", async () => {
  const r = await start();
  await withFactor(r);
  const before = issues(r).length;

  const first = await saveWithPassword(r, context);
  await r.settled();

  owes(first, "email");
  assert.deepEqual((await held(r)).account, undefined);
  assert.deepEqual(outcomes(r).slice(-1), ["next-factor"]);
  // One code, mailed to the address the account has.
  const [second] = issues(r).slice(before);
  assert.equal(issues(r).length, before + 1);
  assert.equal(second.headers.root, first.body.receipt.challenge.root);
  assert.equal(second.headers.number, 0);
  assert.equal(mailedTo(second), address);
  assert.deepEqual(second.payload.upgrade, { account: usernameAccount, principal });
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await answerTo(r, first);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, {
    ...signedIn,
    challenge: first.body.receipt.challenge,
  });
  assert.equal(reply.body.accessToken, "some-signed-token");
  assert.equal(reply.body.tokenType, "Bearer");
  assert.equal(reply.body._tokens, undefined);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.deepEqual(outcomes(r).slice(-1), ["completed"]);
  nothingPlain(r, "some-password");
});

test("an email for an account that asks for a second proof: the answered code gives the session nothing, wrong passwords are counted, and the password then gives it the account", async () => {
  const r = await start();
  await withFactor(r);

  const asked = await saveEmail(r);
  // What is said before the code is answered is what any address is told.
  assert.deepEqual(Object.keys(asked.body).sort(), ["_tokens", "receipt"]);
  const first = await answerTo(r, asked);
  await r.settled();

  owes(first, "password");
  assert.deepEqual((await held(r)).account, undefined);
  // The second challenge has no code, and nobody is mailed.
  const second = issues(r).at(-1);
  assert.equal(second.headers.root, first.body.receipt.challenge.root);
  assert.equal(second.payload.method, "password");
  assert.equal(second.payload.code, undefined);
  assert.equal(mailedTo(second), undefined);

  // A wrong password and the code are each a wrong answer.
  const wrong = await answerWithPassword(r, first, "some-wrong-password");
  const coded = await answerTo(r, first);
  assert.equal(wrong.statusCode, 409);
  assert.equal(wrong.error.message, "This password is wrong.");
  assert.deepEqual(coded.error.toJSON(), wrong.error.toJSON());
  assert.deepEqual((await held(r)).account, undefined);
  r.store("core.session").before.transaction = rendezvous(2);

  const reply = await answerWithPassword(r, first);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, {
    ...signedIn,
    challenge: first.body.receipt.challenge,
  });
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.deepEqual(
    actions(r, "core.challenge").filter((action) => action == "fail").length,
    2
  );
  nothingPlain(r, "some-password", "some-wrong-password");
});

test("a first proof whose answer was lost is sent again: the same second challenge is answered, one code is mailed, and a lost final answer is picked up too", async () => {
  const r = await start();
  await withFactor(r);
  const before = issues(r).length;

  // A password, twice.
  const first = await saveWithPassword(r, context);
  const again = await saveWithPassword(r, context);
  await r.settled();

  owes(again, "email");
  assert.deepEqual(again.body.receipt, first.body.receipt);
  assert.equal(issues(r).length, before + 1);
  assert.deepEqual(proofActions(r).filter((a) => a == "authenticate"), ["authenticate"]);

  // Its code, twice: the second time is a pickup, and signs again.
  const signed = await answerTo(r, first);
  const picked = await answerTo(r, first);
  done(await r.settled());

  assert.equal(signed.statusCode, 202);
  assert.deepEqual(picked.body.context, signed.body.context);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
});

test("an answered code whose answer was lost is sent again: the same password challenge is answered, at the cost of a pickup", async () => {
  const r = await start();
  await withFactor(r);
  const asked = await saveEmail(r);

  const first = await answerTo(r, asked);
  const again = await answerTo(r, asked);
  await r.settled();

  owes(again, "password");
  assert.deepEqual(again.body.receipt, first.body.receipt);
  assert.equal(
    issues(r).filter(({ payload }) => payload.method == "password").length,
    1
  );
  assert.equal(
    actions(r, "core.challenge").filter((action) => action == "pickup").length,
    1
  );
  assert.equal((await answerWithPassword(r, again)).statusCode, 202);
  assert.deepEqual((await held(r)).account, usernameAccount);
});

test("challenge.issue-factor: two requests for one proof's second challenge at one moment make one challenge, count it once, mail one code and are both answered with it", async () => {
  const r = await start();
  await withFactor(r);
  await r.store("core.challenge").seed([
    {
      root: proofRoot,
      action: "authenticate",
      payload: {
        authenticated: "some-date",
        authenticationNumber: 0,
        method: "password",
        required: { method: "email" },
        upgrade: { account: usernameAccount, principal },
      },
      context,
    },
    {
      root: proofRoot,
      action: "complete",
      payload: { source: "some-authenticate-event-hash", outcome: "next-factor" },
    },
  ]);
  const before = issues(r).length;
  const ask = () =>
    r.request("issue-factor.challenge.core", {
      options: { proof: proofRoot },
      context,
      claims,
    });
  // Both have found no challenge before either counts or writes one. They
  // then compete for the count's number and for the challenge's.
  r.store("core.challenge").before.transaction = rendezvous(2);

  const replies = await Promise.all([ask(), ask()]);

  assert.deepEqual(statuses(replies), [202, 202]);
  assert.deepEqual(replies[0].body.receipt, replies[1].body.receipt);
  for (const reply of replies) owes(reply, "email");
  assert.equal(issues(r).length, before + 1);
  assert.equal(mailedTo(issues(r).at(-1)), address);
  // Counted once, under the challenge's own root.
  const [flow, ...more] = challengeEvents(r, "request").filter(
    ({ payload }) => payload.requestId == replies[0].body.receipt.challenge.root
  );
  assert.deepEqual(more, []);
  assert.deepEqual(issues(r).at(-1).payload.factorFlow, {
    root: flow.headers.root,
    requestId: flow.payload.requestId,
  });
});

test("a second challenge that ran out: the same password is proved again, at the cost of a pickup, and a new code is mailed on a new challenge", async () => {
  const r = await start();
  await withFactor(r);
  const first = await saveWithPassword(r, context);
  await r.settled();
  // The code is answered wrong five times.
  for (let tries = 0; tries < 5; tries++)
    assert.equal((await answerTo(r, first, context, "some-wrong-code")).statusCode, 409);
  const spent = await answerTo(r, first);
  assert.equal(spent.error.toJSON().info.reason, "attempts");
  const before = issues(r).length;

  const again = await saveWithPassword(r, context);
  await r.settled();

  owes(again, "email");
  assert.notEqual(
    again.body.receipt.challenge.root,
    first.body.receipt.challenge.root
  );
  assert.equal(issues(r).length, before + 1);
  const proofs = r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.root == proofRoot)
    .map(({ headers }) => headers.action);
  assert.deepEqual(proofs, [
    "authenticate",
    "complete",
    "pickup",
    "authenticate",
    "complete",
  ]);
  const reply = await answerTo(r, again);
  done(await r.settled());
  assert.equal(reply.statusCode, 202);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
});

const enable = (r, from = mine) =>
  r.request("enable-email-factor.account.core", { context: from, claims });
const disable = (r, password = "some-password", from = mine) =>
  r.request("disable-two-factor.account.core", {
    payload: { password },
    context: from,
    claims,
  });

test("account.enable-email-factor: nothing is on until the mailed code is answered, and the request and the notice of the answer then turn it on once", async () => {
  const r = await start();
  await registered(r);
  // An account with no email has no address to mail.
  const none = await enable(r);
  assert.equal(none.statusCode, 409);
  assert.deepEqual(none.error.toJSON().info, { reason: "no-email" });
  await answerTo(r, await addEmail(r), mine);
  await r.settled();

  const asked = await enable(r);

  assert.equal(asked.statusCode, 202);
  assert.deepEqual(Object.keys(asked.body).sort(), ["_tokens", "receipt"]);
  assert.equal(await twoFactorOf(r), undefined);
  const mail = JSON.parse(
    Buffer.from(issues(r).at(-1).payload.delivery, "base64").toString()
  );
  assert.equal(mail.to, address);
  assert.equal(mail.subject, `Your code to turn on two-step sign-in for ${network}`);
  r.store("core.account").before.transaction = rendezvous(2);

  const reply = await answerTo(r, asked, mine);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(await twoFactorOf(r), factorOn.twoFactor);
  assert.equal(accountEvents(r, "enable-two-factor").length, 1);
  // The session had the account already: it is given nothing.
  assert.equal(reply.body.context, undefined);
  // Asked for again, it is on already.
  const twice = await enable(r);
  assert.equal(twice.statusCode, 409);
  assert.deepEqual(twice.error.toJSON().info, { reason: "two-factor-enabled" });
  nothingPlain(r);
});

test("account.enable-email-factor: two codes are answered at one moment, and one turns it on while the other is refused", async () => {
  const r = await start();
  await registered(r);
  await answerTo(r, await addEmail(r), mine);
  await r.settled();
  const asked = [await enable(r), await enable(r)];
  // Both answers' requests and both their notices get to the account store
  // before any of the four has written.
  r.store("core.account").before.transaction = rendezvous(4);

  const answered = await Promise.all(asked.map((reply) => answerTo(r, reply, mine)));
  done(await r.settled());

  assert.deepEqual(statuses(answered).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).slice(-2).sort(), ["completed", "stale-account"]);
  assert.equal(accountEvents(r, "enable-two-factor").length, 1);
  assert.deepEqual(await twoFactorOf(r), factorOn.twoFactor);
});

test("account.disable-two-factor: a wrong password leaves it on, the right one turns it off, and of two at one moment one is written", async () => {
  const r = await start();
  await withFactor(r);

  const wrong = await disable(r, "some-wrong-password");
  assert.equal(wrong.statusCode, 400);
  assert.deepEqual(wrong.error.toJSON().info, { reason: "password" });
  assert.deepEqual(await twoFactorOf(r), factorOn.twoFactor);
  // Both have read the account and counted before either writes to it.
  const turned = () => accountEvents(r, "disable-two-factor").length;
  const replies = await Promise.all([disable(r), disable(r)]);

  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  assert.equal(turned(), 1);
  assert.deepEqual(await twoFactorOf(r), { enabled: false });
  // Asked for again, it is off already, whatever is sent.
  assert.equal((await disable(r, "some-wrong-password")).statusCode, 204);
  assert.equal(turned(), 1);
  nothingPlain(r, "some-password", "some-wrong-password");
});

test("a mailbox that is lost: a session still signed in turns the second proof off with the password, and the password alone then signs in. Without that session it gives nothing", async () => {
  const r = await start();
  await withFactor(r);

  // No session of the account: the password is answered with a challenge
  // only its mailbox can answer.
  owes(await saveWithPassword(r, context), "email");
  assert.deepEqual((await held(r)).account, undefined);

  // A session of the account, the other one, turns it off.
  assert.equal((await disable(r, "some-password", { ...mine, session: other })).statusCode, 202);
  const reply = await saveWithPassword(r, context);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  assert.deepEqual((await held(r)).account, usernameAccount);
});

test("account.recover-password for an account that asks for a second proof: the mailed code alone replaces the password and signs the session in", async () => {
  const r = await start();
  await withFactor(r);

  const reply = await answerTo(r, await recover(r));
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual((await held(r)).account, usernameAccount);
  assert.equal(accountEvents(r, "set-password").length, 1);
  // It still asks for one afterwards.
  assert.deepEqual(await twoFactorOf(r), factorOn.twoFactor);
});

// An authenticator app: the code it shows for a secret, as the apps make it
// (RFC 6238), `steps` steps of 30 seconds from now. Written here apart from
// the command's own, so that the two are held against each other. The
// secret is read as the app reads it, from base32.
const base32Bytes = (text) =>
  Buffer.from(
    [...text]
      .map((letter) =>
        "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0")
      )
      .join("")
      .match(/.{8}/g)
      .map((byte) => parseInt(byte, 2))
  );
const appCode = (secret, steps = 0) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + steps));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[19] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, "0");
};
// The secret of the app the tests below hold, and two recovery codes with
// what an account keeps of each.
const appSecret = Buffer.from("some-secret-of-an-app");
const recoveryCodes = [
  "00112233445566778899aabbccddeeff",
  "ffeeddccbbaa99887766554433221100",
];
const kept = (made, salt) =>
  `${salt}:${createHash("sha256").update(`${salt}:${made}`).digest("hex")}`;
const appOn = { method: "app", enabled: true };
// The username account with an authenticator app as its second proof, as a
// confirmed app leaves it, and with no email unless `email` asks for one.
// No code of the app has been accepted yet.
const withApp = async (r, { email = false } = {}) => {
  await (email ? withEmail(r) : registered(r));
  // A registered account's principal has its first role.
  await r.store("core.principal").seed([
    {
      root: principal.root,
      action: "add-roles",
      payload: { roles: [{ id: "AccountAdmin", subject: usernameAccount }] },
    },
  ]);
  await r.store("core.account").seed([
    {
      root: usernameAccount.root,
      action: "enable-authenticator",
      payload: {
        twoFactor: appOn,
        authenticatorId: "some-authenticator-id",
        authenticatorSecret: await keys.encrypt({
          message: appSecret.toString("hex"),
        }),
        totpStep: 1,
        recoveryCodes: [
          kept(recoveryCodes[0], "some-salt"),
          kept(recoveryCodes[1], "some-other-salt"),
        ],
      },
    },
  ]);
};
const accountState = async (r) =>
  (await r.store("core.account").aggregate(usernameAccount.root)).state;
const begin = (r, from = mine, password = "some-password") =>
  r.request("begin-authenticator.account.core", {
    payload: { password },
    context: from,
    claims,
  });
const confirm = (r, sent, from = mine) =>
  r.request("confirm-authenticator.account.core", {
    payload: { code: sent },
    context: from,
    claims,
  });
const disableWith = (r, sent, from = mine) =>
  r.request("disable-two-factor.account.core", {
    payload: { code: sent },
    context: from,
    claims,
  });
const regenerate = (r, sent, from = mine) =>
  r.request("regenerate-recovery-codes.account.core", {
    payload: { code: sent },
    context: from,
    claims,
  });
// A username and password from a session of its own.
const passwordFrom = (r, from) =>
  r.request("save.session.core", {
    payload: { username: "some-username", password: "some-password" },
    context: from,
    claims,
  });

test("an authenticator app is set up: the secret is answered once and kept encrypted, nothing is on until a code made from it is sent, and the recovery codes are answered once and kept as digests", async () => {
  const r = await start();
  await registered(r);

  // Nothing is waiting yet.
  const early = await confirm(r, "123456");
  assert.equal(early.statusCode, 409);
  assert.deepEqual(early.error.toJSON().info, { reason: "no-authenticator" });

  const begun = await begin(r);

  assert.equal(begun.statusCode, 202);
  assert.deepEqual(Object.keys(begun.body).sort(), ["_id", "_tx", "secret", "uri"]);
  const { secret, uri } = begun.body;
  assert.match(secret, /^[A-Z2-7]{32}$/);
  // The link names the network and the username, and no address.
  assert.equal(
    uri,
    `otpauth://totp/${network}:some-username?secret=${secret}&issuer=${network}&algorithm=SHA1&digits=6&period=30`
  );
  assert.equal(await twoFactorOf(r), undefined);
  const made = base32Bytes(secret);
  // What is kept can be read back only with the key.
  assert.equal(
    await keys.decrypt({ message: (await accountState(r)).authenticatorPending }),
    made.toString("hex")
  );

  // A wrong code, a recovery code and a code of another secret confirm
  // nothing.
  for (const sent of ["some-code", recoveryCodes[0], appCode(appSecret)]) {
    const wrong = await confirm(r, sent);
    assert.equal(wrong.statusCode, 409);
    assert.deepEqual(wrong.error.toJSON().info, { reason: "wrong" });
  }
  assert.equal(await twoFactorOf(r), undefined);

  // Of two confirmations at one moment one is written.
  const replies = await Promise.all([
    confirm(r, appCode(made)),
    confirm(r, appCode(made)),
  ]);

  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  const reply = replies.find(({ statusCode }) => statusCode == 202);
  assert.deepEqual(Object.keys(reply.body).sort(), [
    "_id",
    "_tx",
    "receipt",
    "recoveryCodes",
  ]);
  assert.equal(reply.body.recoveryCodes.length, 10);
  assert.equal(new Set(reply.body.recoveryCodes).size, 10);
  for (const given of reply.body.recoveryCodes) assert.match(given, /^[0-9a-f]{32}$/);
  const state = await accountState(r);
  assert.deepEqual(state.twoFactor, appOn);
  // The secret that was waiting is the account's, and waits no longer.
  assert.equal(
    await keys.decrypt({ message: state.authenticatorSecret }),
    made.toString("hex")
  );
  assert.equal(state.authenticatorPending, undefined);
  assert.equal(state.totpStep, Math.floor(Date.now() / 30000));
  assert.deepEqual(
    state.recoveryCodes,
    reply.body.recoveryCodes.map((given, index) =>
      kept(given, state.recoveryCodes[index].split(":")[0])
    )
  );
  assert.equal(accountEvents(r, "enable-authenticator").length, 1);
  // The code that confirmed it is not taken again, here or at a sign-in.
  const again = await regenerate(r, appCode(made));
  assert.equal(again.statusCode, 409);
  // A second proof is turned off before another is turned on.
  for (const twice of [await begin(r), await confirm(r, appCode(made, 1))]) {
    assert.equal(twice.statusCode, 409);
    assert.deepEqual(twice.error.toJSON().info, { reason: "two-factor-enabled" });
  }
  nothingPlain(r, secret, made.toString("hex"), ...reply.body.recoveryCodes);
});

test("a username and password for an account with an authenticator app: the password gives the session nothing and mails nobody, a wrong code is counted, and the request and the notice of the app's code then give it the account once", async () => {
  const r = await start();
  await withApp(r);
  const before = issues(r).length;

  const first = await saveWithPassword(r, context);
  await r.settled();

  owes(first, "app");
  assert.deepEqual((await held(r)).account, undefined);
  // The second challenge has no code, and nobody is mailed.
  const [second] = issues(r).slice(before);
  assert.equal(issues(r).length, before + 1);
  assert.equal(second.headers.root, first.body.receipt.challenge.root);
  assert.equal(second.payload.method, "app");
  assert.equal(second.payload.code, undefined);
  assert.equal(second.payload.delivery, undefined);
  assert.deepEqual(second.payload.factorAccount, usernameAccount);

  // A wrong code, the password and a code of the step before last are each
  // a wrong answer.
  const wrong = await answerTo(r, first, context, "000000");
  const passworded = await answerWithPassword(r, first);
  const old = await answerTo(r, first, context, appCode(appSecret, -2));
  for (const reply of [wrong, passworded, old]) {
    assert.equal(reply.statusCode, 409);
    assert.equal(reply.error.message, "This code is wrong.");
  }
  assert.deepEqual((await held(r)).account, undefined);
  r.store("core.session").before.transaction = rendezvous(2);

  const sent = appCode(appSecret);
  const reply = await answerTo(r, first, context, sent);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, {
    ...signedIn,
    challenge: first.body.receipt.challenge,
  });
  assert.equal(reply.body.accessToken, "some-signed-token");
  assert.equal(reply.body.tokenType, "Bearer");
  assert.equal(reply.body._tokens, undefined);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.deepEqual(outcomes(r).slice(-1), ["completed"]);
  // The code's step is the account's, written once.
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
  assert.equal((await accountState(r)).totpStep, Math.floor(Date.now() / 30000));
  assert.equal(
    actions(r, "core.challenge").filter((action) => action == "fail").length,
    3
  );
  nothingPlain(r, "some-password", sent, appSecret.toString("hex"));
});

test("an email for an account with an authenticator app: the answered code gives the session nothing, and the app's code then gives it the account", async () => {
  const r = await start();
  await withApp(r, { email: true });

  const asked = await saveEmail(r);
  // What is said before the code is answered is what any address is told.
  assert.deepEqual(Object.keys(asked.body).sort(), ["_tokens", "receipt"]);
  const first = await answerTo(r, asked);
  await r.settled();

  owes(first, "app");
  assert.deepEqual((await held(r)).account, undefined);
  // The mailed code does not answer the second challenge.
  const coded = await answerTo(r, first);
  assert.equal(coded.statusCode, 409);

  const reply = await answerTo(r, first, context, appCode(appSecret));
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
});

test("one code of an app answers two sign-ins at one moment: one is signed in, and the other ends as replayed and is refused the same each time", async () => {
  const r = await start();
  await withApp(r);
  const sessions = [context, { ...context, session: other }];
  const firsts = [];
  for (const from of sessions) firsts.push(await passwordFrom(r, from));
  await r.settled();
  firsts.forEach((first) => owes(first, "app"));
  // Both codes are found right before either answer is written.
  r.store("core.challenge").before.transaction = rendezvous(2);

  const sent = appCode(appSecret);
  const replies = await Promise.all(
    firsts.map((first, index) => answerTo(r, first, sessions[index], sent))
  );
  done(await r.settled());

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).slice(-2).sort(), ["completed", "factor-replayed"]);
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
  const lost = replies.findIndex(({ statusCode }) => statusCode == 409);
  assert.deepEqual(replies[lost].error.toJSON().info, { reason: "factor-replayed" });
  // Sent again, it is picked up and refused the same, and nothing more is
  // written to the account.
  const again = await answerTo(r, firsts[lost], sessions[lost], sent);
  assert.deepEqual(again.error.toJSON(), replies[lost].error.toJSON());
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
  // A third sign-in is not answered by that code any more.
  r.store("core.challenge").before.transaction = undefined;
  const third = { ...context, session: { ...session, root: "some-third-session-root" } };
  await r.store("core.session").seed([{ root: third.session.root, action: "start" }]);
  const late = await answerTo(r, await passwordFrom(r, third), third, sent);
  assert.equal(late.statusCode, 409);
  assert.deepEqual(late.error.toJSON().info, { reason: "wrong" });
});

test("a recovery code signs in once: a lost answer is picked up with the same code and uses no other, and the code answers no other sign-in, at one moment or later", async () => {
  const r = await start();
  await withApp(r);
  const first = await saveWithPassword(r, context);
  await r.settled();

  const reply = await answerTo(r, first, context, recoveryCodes[0]);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.deepEqual((await accountState(r)).recoveryCodes, [
    kept(recoveryCodes[1], "some-other-salt"),
  ]);
  // The answer never arrived: the same code is sent again.
  const again = await answerTo(r, first, context, recoveryCodes[0]);
  assert.equal(again.statusCode, 202);
  assert.deepEqual(again.body.context, reply.body.context);
  // Another code does not pick it up.
  const other2 = await answerTo(r, first, context, recoveryCodes[1]);
  assert.equal(other2.statusCode, 409);
  assert.equal(accountEvents(r, "use-recovery-code").length, 1);
  assert.equal(
    actions(r, "core.challenge").filter((action) => action == "pickup").length,
    2
  );

  // The one code that is left, from two more sessions at one moment.
  const sessions = [
    { ...context, session: other },
    { ...context, session: { ...session, root: "some-third-session-root" } },
  ];
  await r.store("core.session").seed([{ root: sessions[1].session.root, action: "start" }]);
  const firsts = [];
  for (const from of sessions) firsts.push(await passwordFrom(r, from));
  await r.settled();
  r.store("core.challenge").before.transaction = rendezvous(2);

  const replies = await Promise.all(
    firsts.map((asked, index) => answerTo(r, asked, sessions[index], recoveryCodes[1]))
  );
  done(await r.settled());

  assert.deepEqual(statuses(replies).sort(), [202, 409]);
  assert.deepEqual(outcomes(r).slice(-2).sort(), ["completed", "factor-replayed"]);
  assert.equal(accountEvents(r, "use-recovery-code").length, 2);
  assert.deepEqual((await accountState(r)).recoveryCodes, []);
  nothingPlain(r, "some-password", ...recoveryCodes);
});

test("an app's code whose answer was lost is sent again: the sign-in is picked up from a hash of the code, and the account takes that code nowhere else", async () => {
  const r = await start();
  await withApp(r);
  const first = await saveWithPassword(r, context);
  await r.settled();
  const sent = appCode(appSecret);

  const reply = await answerTo(r, first, context, sent);
  done(await r.settled());
  const again = await answerTo(r, first, context, sent);
  const wrong = await answerTo(r, first, context, appCode(appSecret, 1));

  assert.equal(reply.statusCode, 202);
  assert.equal(again.statusCode, 202);
  assert.deepEqual(again.body.context, reply.body.context);
  // The next code is right for the account and wrong for this answer.
  assert.equal(wrong.statusCode, 409);
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
  const [answered] = r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.action == "answer")
    .slice(-1);
  assert(await compare(sent, answered.payload.proof));
  nothingPlain(r, sent);
});

test("account.regenerate-recovery-codes: a code of the app replaces every recovery code, a recovery code does not, and tries are counted", async () => {
  const r = await start();
  await withApp(r);

  const refused = await regenerate(r, recoveryCodes[0]);
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(refused.error.toJSON().info, { reason: "wrong" });

  const reply = await regenerate(r, appCode(appSecret, -1));

  assert.equal(reply.statusCode, 202);
  assert.equal(reply.body.recoveryCodes.length, 10);
  const state = await accountState(r);
  assert.equal(state.recoveryCodes.length, 10);
  assert.deepEqual(state.twoFactor, appOn);
  // The old ones answer nothing, and a new one signs in.
  const first = await saveWithPassword(r, context);
  await r.settled();
  assert.equal((await answerTo(r, first, context, recoveryCodes[0])).statusCode, 409);
  assert.equal(
    (await answerTo(r, first, context, reply.body.recoveryCodes[3])).statusCode,
    202
  );
  done(await r.settled());
  assert.equal((await accountState(r)).recoveryCodes.length, 9);
  // Five tries in fifteen minutes: two so far, three more, and the right
  // code is then refused with the rest.
  for (let tries = 0; tries < 3; tries++)
    assert.deepEqual((await regenerate(r, "000000")).error.toJSON().info.reason, "wrong");
  const limited = await regenerate(r, appCode(appSecret, 1));
  assert.equal(limited.statusCode, 409);
  assert.deepEqual(limited.error.toJSON().info, { reason: "requests" });
  nothingPlain(r, ...reply.body.recoveryCodes);
});

test("account.disable-two-factor for an app: the password alone leaves it on, a code of the app or a recovery code turns it off, and of two at one moment one is written", async () => {
  const r = await start();
  await withApp(r);

  const passworded = await disable(r);
  assert.equal(passworded.statusCode, 409);
  assert.deepEqual(passworded.error.toJSON().info, { reason: "wrong" });
  const wrong = await disableWith(r, "000000");
  assert.equal(wrong.statusCode, 409);
  assert.deepEqual(await twoFactorOf(r), appOn);

  const replies = await Promise.all([
    disableWith(r, appCode(appSecret)),
    disableWith(r, recoveryCodes[0]),
  ]);

  assert.deepEqual(statuses(replies).sort(), [202, 412]);
  assert.equal(accountEvents(r, "disable-two-factor").length, 1);
  assert.deepEqual(await twoFactorOf(r), { enabled: false });
  // Off, the password alone signs in, and no code of the app is asked for.
  const reply = await saveWithPassword(r, context);
  done(await r.settled());
  assert.equal(reply.statusCode, 202);
  assert.deepEqual(reply.body.context, signedIn);
  // The app can be set up again, with a new secret.
  assert.equal((await begin(r)).statusCode, 202);
});

test("an app that is lost: a recovery code signs in, and with neither the app nor a code the password and the mailbox together give nothing", async () => {
  const r = await start();
  await withApp(r, { email: true });

  // The password, then the mailbox: each is answered with a challenge only
  // the app or a recovery code can answer.
  const byPassword = await saveWithPassword(r, context);
  owes(byPassword, "app");
  const byMail = await answerTo(r, await saveEmail(r));
  owes(byMail, "app");
  // The mailbox does not turn the second proof into a mailed one.
  const enabled = await enable(r, { ...mine, session: other });
  assert.equal(enabled.statusCode, 409);
  assert.deepEqual((await held(r)).account, undefined);

  const reply = await answerTo(r, byMail, context, recoveryCodes[1]);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual((await held(r)).account, usernameAccount);
});

test("account.recover-password for an account with an authenticator app: the mailed code replaces nothing, and the app's code then replaces the password once and signs the session in", async () => {
  const r = await start();
  await withApp(r, { email: true });

  const first = await answerTo(r, await recover(r));
  await r.settled();

  owes(first, "app");
  assert.equal(accountEvents(r, "set-password").length, 0);
  assert.deepEqual((await held(r)).account, undefined);
  assert(await compare("some-password", (await accountState(r)).password));
  // Both runs of the answer get to the account store before either writes.
  r.store("core.account").before.transaction = rendezvous(2);

  const reply = await answerTo(r, first, context, appCode(appSecret));
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(outcomes(r).slice(-1), ["completed"]);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  // The code's use, then the password, each once and in that order.
  assert.deepEqual(
    r
      .store("core.account")
      .events()
      .slice(-2)
      .map(({ headers }) => headers.action),
    ["record-totp-step", "set-password"]
  );
  const state = await accountState(r);
  assert(await compare("some-new-password", state.password));
  assert.deepEqual(state.twoFactor, appOn);
  nothingPlain(r, "some-new-password");
});

test("account.recover-password for an account with an authenticator app, when the account changed after the code was mailed: the app's code is used, the password is not replaced, and the answer ends as out of date", async () => {
  const r = await start();
  await withApp(r, { email: true });
  const first = await answerTo(r, await recover(r));
  await r.settled();
  // The password is replaced from a session of the account meanwhile.
  assert.equal(
    (
      await r.request("set-password.account.core", {
        payload: {
          currentPassword: "some-password",
          password: "some-third-password",
        },
        context: { ...mine, session: other },
        claims,
      })
    ).statusCode,
    202
  );

  const reply = await answerTo(r, first, context, appCode(appSecret));
  done(await r.settled());

  assert.equal(reply.statusCode, 409);
  assert.deepEqual(reply.error.toJSON().info, { reason: "stale-account" });
  assert.deepEqual(outcomes(r).slice(-1), ["stale-account"]);
  assert(await compare("some-third-password", (await accountState(r)).password));
  assert.deepEqual((await held(r)).account, undefined);
});

// An app set up for the account by its own session, as a person does it.
// Answers the secret the app holds; its code of this moment is used.
const enrol = async (r) => {
  const made = base32Bytes((await begin(r, { ...mine, session: other })).body.secret);
  const confirmed = await confirm(r, appCode(made), { ...mine, session: other });
  assert.equal(confirmed.statusCode, 202);
  return made;
};

// The username account with an address and no second proof, its principal
// holding its first role as a registered account's does.
const mailable = async (r) => {
  await withEmail(r);
  await r.store("core.principal").seed([
    {
      root: principal.root,
      action: "add-roles",
      payload: { roles: [{ id: "AccountAdmin", subject: usernameAccount }] },
    },
  ]);
};

test("a second proof turned on after a sign-in's code was mailed: the code alone signs nobody in, and the app's code or the password is asked for as if it had been on", async () => {
  // An authenticator app.
  let r = await start();
  await mailable(r);
  let asked = await saveEmail(r);
  const made = await enrol(r);

  let first = await answerTo(r, asked);
  await r.settled();

  owes(first, "app");
  assert.deepEqual((await held(r)).account, undefined);
  const reply = await answerTo(r, first, context, appCode(made, 1));
  done(await r.settled());
  assert.equal(reply.statusCode, 202);
  assert.deepEqual((await held(r)).account, usernameAccount);

  // A mailed code as the second proof: the password is asked for.
  r = await start();
  await mailable(r);
  asked = await saveEmail(r);
  await r
    .store("core.account")
    .seed([
      { root: usernameAccount.root, action: "enable-two-factor", payload: factorOn },
    ]);

  first = await answerTo(r, asked);
  await r.settled();

  owes(first, "password");
  assert.deepEqual((await held(r)).account, undefined);
  const wrong = await answerWithPassword(r, first, "some-wrong-password");
  assert.equal(wrong.statusCode, 409);
  assert.equal((await answerWithPassword(r, first)).statusCode, 202);
  done(await r.settled());
  assert.deepEqual((await held(r)).account, usernameAccount);

  // One turned off before the code is answered is asked for no longer.
  r = await start();
  await withApp(r, { email: true });
  asked = await saveEmail(r);
  assert.equal(
    (await disableWith(r, recoveryCodes[0], { ...mine, session: other })).statusCode,
    202
  );
  assert.equal((await answerTo(r, asked)).statusCode, 202);
  done(await r.settled());
  assert.deepEqual((await held(r)).account, usernameAccount);
});

test("a password replaced as an app's code is answered: the code's use is written at the account's next number and signs in, and the code is then used", async () => {
  const r = await start();
  await withApp(r);
  const first = await passwordFrom(r, context);
  await r.settled();
  owes(first, "app");
  // The code is found right, and the password is replaced before its answer
  // is written: the number its use was to take is gone.
  let replaced;
  r.store("core.challenge").before.transaction = async () => {
    if (replaced) return;
    replaced = r.request("set-password.account.core", {
      payload: {
        currentPassword: "some-password",
        password: "some-third-password",
      },
      context: { ...mine, session: other },
      claims,
    });
    assert.equal((await replaced).statusCode, 202);
  };

  const sent = appCode(appSecret);
  const reply = await answerTo(r, first, context, sent);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(outcomes(r).slice(-1), ["completed"]);
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  assert.equal(accountEvents(r, "record-totp-step").length, 1);
  const state = await accountState(r);
  assert(await compare("some-third-password", state.password));
  assert.equal(state.totpStep, Math.floor(Date.now() / 30000));
  // The code answers no other sign-in.
  const third = { ...context, session: { ...session, root: "some-third-session-root" } };
  await r.store("core.session").seed([{ root: third.session.root, action: "start" }]);
  const late = await answerTo(
    r,
    await r.request("save.session.core", {
      payload: { username: "some-username", password: "some-third-password" },
      context: third,
      claims,
    }),
    third,
    sent
  );
  assert.equal(late.statusCode, 409);
  assert.deepEqual(late.error.toJSON().info, { reason: "wrong" });
});

test("an app turned off leaves nothing to confirm: its secret, step and recovery codes are dropped, and the old app's next code turns nothing on without a new secret", async () => {
  const r = await start();
  await registered(r);
  const made = await enrol(r);
  assert.equal((await disableWith(r, appCode(made, 1))).statusCode, 202);

  const state = await accountState(r);
  assert.deepEqual(state.twoFactor, { enabled: false });
  for (const field of [
    "authenticatorPending",
    "authenticatorId",
    "authenticatorSecret",
    "totpStep",
    "recoveryCodes",
  ])
    assert.equal(field in state, false);
  const again = await confirm(r, appCode(made, 1));
  assert.equal(again.statusCode, 409);
  assert.deepEqual(again.error.toJSON().info, { reason: "no-authenticator" });
  assert.deepEqual(await twoFactorOf(r), { enabled: false });
});

test("an app replaced by another as its code is answered: the code was checked against the first, so its use is not written to the second, the answer ends as replayed and the session is given nothing", async () => {
  const r = await start();
  await withApp(r);
  const first = await passwordFrom(r, context);
  await r.settled();
  owes(first, "app");
  // The code is found right against the first app. Before its answer is
  // written that app is turned off and another set up, with a code of an
  // earlier step than the one being answered.
  let second;
  r.store("core.challenge").before.transaction = async () => {
    if (second) return;
    second = true;
    const from = { ...mine, session: other };
    assert.equal((await disableWith(r, recoveryCodes[0], from)).statusCode, 202);
    const made = base32Bytes((await begin(r, from)).body.secret);
    assert.equal((await confirm(r, appCode(made, -1), from)).statusCode, 202);
    second = made;
  };

  // A code of the step after this one, which the first app's secret makes.
  const reply = await answerTo(r, first, context, appCode(appSecret, 1));
  done(await r.settled());

  assert.equal(reply.statusCode, 409);
  assert.deepEqual(reply.error.toJSON().info, { reason: "factor-replayed" });
  assert.deepEqual(outcomes(r).slice(-1), ["factor-replayed"]);
  assert.deepEqual(await held(r), { account: undefined, upgrades: 0 });
  assert.deepEqual(accountEvents(r, "record-totp-step"), []);
  // The second app is as it was confirmed: on, with its own step.
  const state = await accountState(r);
  assert.deepEqual(state.twoFactor, appOn);
  assert.notEqual(state.authenticatorId, "some-authenticator-id");
  assert.equal(state.totpStep, Math.floor(Date.now() / 30000) - 1);
  assert.equal(
    await keys.decrypt({ message: state.authenticatorSecret }),
    second.toString("hex")
  );
});

// A session of its own for each sign-in, started as any other is.
const sessionOf = async (r, number) => {
  const from = {
    ...context,
    session: { ...session, root: `some-session-root-${number}` },
  };
  await r.store("core.session").seed([{ root: from.session.root, action: "start" }]);
  return from;
};
const challengeEvents = (r, action) =>
  r
    .store("core.challenge")
    .events()
    .filter(({ headers }) => headers.action == action);
// What these writes say for themselves. The framework's own record of the
// request, which it keeps beside every event, is not theirs to shape.
const said = (r) =>
  JSON.stringify(
    r
      .store("core.challenge")
      .events()
      .map(({ headers, payload }) => [headers.root, payload])
  );
// The times a count still holds, and the places held on it.
const counted = async (r, root) =>
  (await r.store("core.challenge").aggregate(root)).state.requests;
const reserved = async (r, root) =>
  (await r.store("core.challenge").aggregate(root)).state.reservations;
const passwordAt = (r, from, { password = "some-password", callerHmac } = {}) =>
  r.request("password.challenge.core", {
    payload: { username: "some-username", password },
    context: from,
    claims,
    callerHmac,
  });

test("challenge.password: a right password uses up none of the caller's tries, so six sessions sign in from one caller one after another", async () => {
  const r = await start();
  await registered(r);
  const callerHmac = "7".repeat(64);

  for (let number = 1; number <= 6; number++) {
    const reply = await passwordAt(r, await sessionOf(r, number), { callerHmac });
    done(await r.settled());
    assert.equal(reply.statusCode, 202);
    assert.deepEqual(reply.body.receipt, { account: usernameAccount });
  }

  // Each try held a place for the caller and was counted for everyone, and
  // the caller's place was given back by its own id.
  const tries = challengeEvents(r, "reserve-request");
  const all = challengeEvents(r, "request");
  const releases = challengeEvents(r, "release-request");
  assert.equal(tries.length, 6);
  assert.equal(all.length, 6);
  assert.equal(releases.length, 6);
  assert.deepEqual(challengeEvents(r, "commit-request"), []);
  const [{ headers: mine }] = tries;
  const [{ headers: everyone }] = all;
  for (const [index, release] of releases.entries()) {
    const taken = tries[index];
    assert.equal(release.headers.root, mine.root);
    assert.equal(taken.headers.root, mine.root);
    assert.deepEqual(release.payload, { requestId: taken.payload.requestId });
  }
  assert.deepEqual(await counted(r, mine.root), []);
  assert.deepEqual(await reserved(r, mine.root), []);
  // Everyone's count keeps them all.
  assert.equal((await counted(r, everyone.root)).length, 6);
  nothingPlain(r, "some-password");
  assert(!said(r).includes(callerHmac));
});

test("challenge.password: five wrong passwords from one caller are refused a sixth, and the right ones sent between them take none of them back", async () => {
  const r = await start();
  await registered(r);
  const callerHmac = "7".repeat(64);

  for (let number = 1; number <= 5; number++) {
    const wrong = await passwordAt(r, context, { password: "some-wrong-password", callerHmac });
    assert.deepEqual(wrong.error.toJSON().info, { reason: "credentials" });
    if (number == 5) break;
    const right = await passwordAt(r, await sessionOf(r, number), { callerHmac });
    done(await r.settled());
    assert.equal(right.statusCode, 202);
  }

  const [{ headers: mine }] = challengeEvents(r, "reserve-request");
  assert.equal((await counted(r, mine.root)).length, 5);
  assert.deepEqual(await reserved(r, mine.root), []);
  const refused = await passwordAt(r, await sessionOf(r, 5), { callerHmac });
  assert.equal(refused.statusCode, 409);
  assert.deepEqual(refused.error.toJSON().info, { reason: "requests" });
  // From another caller the right password still signs in.
  const elsewhere = await passwordAt(r, await sessionOf(r, 6), { callerHmac: "8".repeat(64) });
  assert.equal(elsewhere.statusCode, 202);
});

test("challenge.password: a wrong password counted at the moment a right one gives its place back: the place is given back all the same, and only the wrong one stays counted", async () => {
  const r = await start();
  await registered(r);
  // The right password holds a place, then is found right. Before the place
  // is given back, a wrong one from the same caller takes the numbers after
  // it, so the write that gives it back loses its number and is made again.
  let writes = 0;
  let wrong;
  r.store("core.challenge").before.transaction = async () => {
    if (++writes == 2) wrong = await signIn(r, "some-wrong-password");
  };

  const reply = await signIn(r);
  done(await r.settled());

  assert.equal(reply.statusCode, 202);
  assert.deepEqual(wrong.error.toJSON().info, { reason: "credentials" });
  assert.deepEqual(await held(r), { account: usernameAccount, upgrades: 1 });
  const [{ headers: mine, payload: right }] = challengeEvents(r, "reserve-request");
  const [release, ...more] = challengeEvents(r, "release-request");
  assert.deepEqual(more, []);
  assert.deepEqual(release.payload, { requestId: right.requestId });
  assert.equal((await counted(r, mine.root)).length, 1);
  assert.deepEqual(await reserved(r, mine.root), []);
});

test("a caller with the password and no code of the app is made five second challenges in fifteen minutes and no sixth, and a sign-in that is finished gives its one back", async () => {
  const r = await start();
  await withApp(r);
  const callerHmac = "7".repeat(64);
  const save = (from) =>
    r.request("save.session.core", {
      payload: { username: "some-username", password: "some-password" },
      context: from,
      claims,
      callerHmac,
    });

  const sessions = [];
  const firsts = [];
  for (let number = 1; number <= 5; number++) {
    sessions.push(await sessionOf(r, number));
    firsts.push(await save(sessions.at(-1)));
    await r.settled();
    owes(firsts.at(-1), "app");
  }

  // Every password was right, so none is counted, and each second challenge
  // names where it was counted and nothing else of it.
  const flows = issues(r)
    .slice(-5)
    .map(({ payload }) => payload.factorFlow);
  const [{ root }] = flows;
  for (const flow of flows) assert.deepEqual(Object.keys(flow), ["root", "requestId"]);
  assert.equal(new Set(flows.map((flow) => flow.root)).size, 1);
  assert.equal((await counted(r, root)).length, 5);
  assert.equal(challengeEvents(r, "release-request").length, 5);

  const last = await sessionOf(r, 6);
  const sixth = await save(last);
  await r.settled();
  assert.equal(sixth.statusCode, 409);
  assert.deepEqual(sixth.error.toJSON().info, { reason: "requests" });
  assert.equal(issues(r).filter(({ payload }) => payload.factorFlow).length, 5);

  // A wrong code leaves its challenge counted. The app's code takes it
  // back, and signs the session in.
  const wrong = await r.request("answer.challenge.core", {
    payload: { code: "000000" },
    context: { ...sessions[0], challenge: firsts[0].body.receipt.challenge },
    claims,
    callerHmac,
  });
  assert.equal(wrong.statusCode, 409);
  assert.equal((await counted(r, root)).length, 5);
  const reply = await r.request("answer.challenge.core", {
    payload: { code: appCode(appSecret) },
    context: { ...sessions[0], challenge: firsts[0].body.receipt.challenge },
    claims,
    callerHmac,
  });
  done(await r.settled());
  assert.equal(reply.statusCode, 202);
  assert.equal((await counted(r, root)).length, 4);
  const [release] = challengeEvents(r, "release-request").slice(-1);
  assert.equal(release.headers.root, root);
  assert.deepEqual(release.payload, { requestId: flows[0].requestId });

  // The sixth session's password, sent again, is now given its challenge.
  owes(await save(last), "app");
  assert.equal((await counted(r, root)).length, 5);
  // From another caller the same account is asked for its code as before.
  owes(await r.request("save.session.core", {
    payload: { username: "some-username", password: "some-password" },
    context: await sessionOf(r, 7),
    claims,
    callerHmac: "8".repeat(64),
  }), "app");
  nothingPlain(r, "some-password");
  for (const sent of [callerHmac, "8".repeat(64), usernameAccount.root])
    assert(
      !JSON.stringify(
        [...challengeEvents(r, "request"), ...challengeEvents(r, "release-request")].map(
          ({ headers, payload }) => [headers.root, payload]
        )
      ).includes(sent)
    );
  assert(!said(r).includes(callerHmac));
});
