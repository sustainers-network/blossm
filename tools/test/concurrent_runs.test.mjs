// What happens when two runs of the same work overlap: the request that
// saved an event and that event's notice, two notices, or two requests.
// Every test holds both runs at a point after their reads and before a
// write, so that neither can see what the other is about to store.
import assert from "node:assert/strict";
import { test } from "node:test";
import runtime, { rendezvous } from "../runtime.mjs";

const network = "local.network";
const core = "services/core/domains";
const system = "services/system/domains";

const session = { root: "some-session-root", service: "core", network };
const context = { session, network };
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };

const start = async (options) => {
  const r = await runtime({
    network,
    stores: [
      ...["session", "scene", "principal", "group", "challenge"].map(
        (domain) => `${core}/${domain}/event_store`
      ),
      ...["node", "key"].map((domain) => `${system}/${domain}/event_store`),
    ],
    commands: [
      `${core}/session/commands/upgrade`,
      `${core}/scene/commands/register`,
      `${core}/scene/commands/delete`,
      `${core}/challenge/commands/answer`,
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
    ...options,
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
  const r = await start({ publishing: false });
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
  await r
    .store("core.session")
    .seed([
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
