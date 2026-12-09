import assert from "node:assert/strict";

import main from "../../main.js";
import deps from "../../deps.js";

const service = "core";
const network = "some.network";
process.env.SERVICE = service;
process.env.NETWORK = network;

const root = "some-group-root";
const who = (name) => ({ root: `${name}-root`, service, network });
const [admin, other, member, outsider] = ["admin", "other", "member", "outsider"].map(who);
const as = (principal) => ({ network, principal });
const subject = { root, domain: "group", service, network };

const stale = () =>
  Object.assign(new Error("Event number incorrect."), { statusCode: 412 });

// What the group store and the principal store do with the events this
// command and `group.apply-principal` write. The build of a procedure holds
// only that procedure's files, so the stores' own handlers can't be imported.
const handlers = {
  "set-admins": (state, { admins }) => ({ ...state, admins }),
  "add-networks": (state, { networks }) => ({ ...state, networks }),
  "set-principal-roles": (state, payload) => ({ ...state, ...payload }),
};

// A group store that numbers each root's events and refuses a number that is
// taken, a principal store that holds what each record last said, and the
// command asked through them. `apply` stands in for `group.apply-principal`.
const fixture = () => {
  const roots = new Map();
  const held = new Map();
  const writes = [];
  const applied = [];
  const events = (at) => roots.get(at) ?? roots.set(at, []).get(at);
  const state = (at) =>
    events(at).reduce((s, e) => handlers[e.action](s, e.payload), {});
  const aggregateFn = async (at, { domain, notFoundThrows = true } = {}) => {
    if (domain == "principal")
      return held.has(at)
        ? { state: { roles: held.get(at).map((id) => ({ id, subject })) } }
        : undefined;
    if (!roots.has(at) || !events(at).length) {
      if (notFoundThrows)
        throw Object.assign(new Error("This root wasn't found."), { statusCode: 404 });
      return undefined;
    }
    return { state: state(at), lastEventNumber: events(at).length - 1 };
  };
  const logEventsFn = async (sent) => {
    // One write: any taken number refuses all of it.
    const next = new Map();
    for (const event of sent) {
      const number = next.get(event.root) ?? events(event.root).length;
      if (event.correctNumber != undefined && event.correctNumber != number)
        throw stale();
      next.set(event.root, number + 1);
    }
    for (const event of sent) events(event.root).push(event);
    writes.push(sent);
  };
  const fixtureState = { applies: true };
  const commandFn = async (call) => {
    assert.equal(call.domain, "group");
    assert.equal(call.name, "apply-principal");
    if (!fixtureState.applies) throw new Error("The principal store is away.");
    const { slice, revision } = call.options;
    const record = events(slice)[revision];
    assert.equal(record.action, "set-principal-roles");
    applied.push({ principal: record.payload.principal.root, revision });
    held.set(record.payload.principal.root, record.payload.roles);
    events(slice).push({
      action: "complete-principal-roles",
      payload: { revision },
    });
    return { statusCode: 204 };
  };
  handlers["complete-principal-roles"] = (s, { revision }) => ({
    ...s,
    applied: Math.max(s.applied ?? -1, revision),
  });
  const ask = (operation, options, context, at = root) =>
    main({
      root: at,
      context,
      options: { operation, ...options },
      aggregateFn,
      logEventsFn,
      commandFn,
    });
  return {
    ask,
    state,
    events,
    held,
    writes,
    applied,
    fixtureState,
    aggregateFn,
    logEventsFn,
    commandFn,
  };
};

// A group with an admin, a second admin and a member.
const grouped = async () => {
  const f = fixture();
  const result = await f.ask("set", {
    network,
    principals: [
      { ...admin, roles: ["GroupMember", "GroupAdmin"] },
      { ...other, roles: ["GroupAdmin", "GroupMember"] },
      { ...member, roles: ["GroupMember"] },
    ],
  });
  assert.deepEqual(result, {
    statusCode: 202,
    response: { receipt: { group: { root, service, network } } },
  });
  f.writes.length = 0;
  f.applied.length = 0;
  return f;
};

const named = (principal, roles) => ({ principals: [{ ...principal, ...(roles && { roles }) }] });
const roles = (f, principal) => f.held.get(principal.root) || [];
const admins = (f) => f.state(root).admins;

describe("Command handler unit tests", () => {
  it("should make a group that is not there with exactly what is set, its admins and the network", async () => {
    const f = await grouped();
    assert.deepEqual(admins(f), [admin.root, other.root]);
    assert.deepEqual(f.state(root).networks, [network]);
    // The roles are kept lowest first, however they were named.
    assert.deepEqual(roles(f, other), ["GroupMember", "GroupAdmin"]);
    assert.deepEqual(roles(f, member), ["GroupMember"]);
  });

  it("should write the record at revision 0 and the admins at number 0 for a new group, in one write", async () => {
    const f = fixture();
    await f.ask("set", { network, principals: [{ ...admin, roles: ["GroupAdmin", "GroupMember"] }] });
    assert.equal(f.writes.length, 1);
    const [[record, list, networks]] = f.writes;
    assert.deepEqual(
      { action: record.action, correctNumber: record.correctNumber, payload: record.payload },
      {
        action: "set-principal-roles",
        correctNumber: 0,
        payload: {
          group: { root, service, network },
          principal: admin,
          roles: ["GroupMember", "GroupAdmin"],
          revision: 0,
        },
      }
    );
    assert.deepEqual(list, {
      action: "set-admins",
      root,
      correctNumber: 0,
      payload: { admins: [admin.root] },
    });
    assert.deepEqual(networks, {
      action: "add-networks",
      root,
      payload: { networks: [network] },
    });
    // A root of its own for the pair, shaped as a uuid.
    assert.match(record.root, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("should make a new group for an add with no root, with the caller as its admin", async () => {
    const f = fixture();
    const made = deps.uuid;
    deps.uuid = () => "new-group-root";
    try {
      const result = await f.ask(
        "add",
        { principals: [{ ...admin, roles: ["GroupMember"] }, { ...member, roles: ["GroupMember"] }] },
        as(admin),
        null
      );
      assert.deepEqual(result.response.receipt.group, { root: "new-group-root", service, network });
    } finally {
      deps.uuid = made;
    }
    assert.deepEqual(f.state("new-group-root"), { admins: [admin.root], networks: [network] });
    assert.deepEqual(f.applied.map(({ principal }) => principal), [admin.root, member.root]);
  });

  it("should add a member and write the admins again, numbered, though they are the same", async () => {
    const f = await grouped();
    const result = await f.ask("add", named(outsider, ["GroupMember"]), as(admin));
    assert.deepEqual(result, { statusCode: 202 });
    const [[record, list]] = f.writes;
    assert.deepEqual(record.payload.roles, ["GroupMember"]);
    assert.deepEqual(list, {
      action: "set-admins",
      root,
      correctNumber: 2,
      payload: { admins: [admin.root, other.root] },
    });
    assert.deepEqual(roles(f, outsider), ["GroupMember"]);
  });

  it("should promote by adding the role to what is held, at the record's next number", async () => {
    const f = await grouped();
    await f.ask("add", named(member, ["GroupAdmin"]), as(admin));
    const [[record]] = f.writes;
    // The record's first event and its completion are numbers 0 and 1.
    assert.equal(record.correctNumber, 2);
    assert.equal(record.payload.revision, 2);
    assert.deepEqual(roles(f, member), ["GroupMember", "GroupAdmin"]);
    assert.deepEqual(admins(f), [admin.root, other.root, member.root]);
  });

  it("should demote, put out, and change nothing for someone who is not in the group", async () => {
    const f = await grouped();
    assert.equal((await f.ask("remove", named(other, ["GroupAdmin"]), as(admin))).statusCode, 202);
    assert.deepEqual(roles(f, other), ["GroupMember"]);
    assert.deepEqual(admins(f), [admin.root]);
    assert.equal((await f.ask("remove", named(other), as(admin))).statusCode, 202);
    assert.deepEqual(roles(f, other), []);
    f.writes.length = 0;
    assert.deepEqual(await f.ask("remove", named(other), as(admin)), { statusCode: 204 });
    assert.deepEqual(await f.ask("remove", named(outsider), as(admin)), { statusCode: 204 });
    assert.deepEqual(await f.ask("remove", named(member, ["GroupAdmin"]), as(admin)), { statusCode: 204 });
    assert.deepEqual(f.writes, []);
  });

  it("should answer 204 and write nothing when what is asked is held already", async () => {
    const f = await grouped();
    assert.deepEqual(await f.ask("add", named(member, ["GroupMember"]), as(admin)), { statusCode: 204 });
    assert.deepEqual(await f.ask("add", named(other, ["GroupAdmin"]), as(admin)), { statusCode: 204 });
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.applied, []);
  });

  it("should let a member leave and nobody but an admin change anyone else", async () => {
    const f = await grouped();
    for (const [by, change] of [
      [member, () => f.ask("add", named(outsider, ["GroupMember"]), as(member))],
      [member, () => f.ask("remove", named(other), as(member))],
      [outsider, () => f.ask("remove", named(outsider), as(outsider))],
      [outsider, () => f.ask("add", named(outsider, ["GroupMember"]), as(outsider))],
    ])
      await assert.rejects(change(), { statusCode: 403 }, by.root);
    assert.deepEqual(f.writes, []);
    assert.equal((await f.ask("remove", named(member), as(member))).statusCode, 202);
    assert.deepEqual(roles(f, member), []);
  });

  it("should refuse an admin who removes or demotes themselves, and a caller from a network the group does not let in", async () => {
    const f = await grouped();
    for (const sent of [undefined, ["GroupAdmin"]])
      await assert.rejects(f.ask("remove", named(admin, sent), as(admin)), {
        statusCode: 403,
        message: "Another admin has to remove you from this group.",
      });
    for (const operation of ["add", "remove"])
      await assert.rejects(
        f.ask(operation, named(member, ["GroupAdmin"]), { ...as(admin), network: "another.network" }),
        { statusCode: 403 }
      );
    assert.deepEqual(f.writes, []);
  });

  it("should decide who is an admin from the group's list, not from the roles held", async () => {
    const f = await grouped();
    f.fixtureState.applies = false;
    // Put out, with the roles not yet taken from the principal.
    await assert.rejects(f.ask("remove", named(other), as(admin)), { message: "The principal store is away." });
    assert.deepEqual(roles(f, other), ["GroupMember", "GroupAdmin"]);
    await assert.rejects(f.ask("add", named(outsider, ["GroupMember"]), as(other)), { statusCode: 403 });
    await assert.rejects(f.ask("remove", named(member), as(other)), { statusCode: 403 });
  });

  it("should refuse the whole change when the group's number was taken, and write nothing", async () => {
    const f = await grouped();
    // Another change is written between this one's reads and its write.
    let crossed = false;
    const result = main({
      root,
      context: as(admin),
      options: { operation: "add", ...named(outsider, ["GroupMember"]) },
      aggregateFn: async (...args) => {
        const found = await f.aggregateFn(...args);
        if (!crossed && args[0] != root) {
          crossed = true;
          await f.ask("remove", named(member), as(other));
        }
        return found;
      },
      logEventsFn: f.logEventsFn,
      commandFn: f.commandFn,
    });
    await assert.rejects(result, { statusCode: 412 });
    // Only the change that crossed it is written.
    assert.equal(f.writes.length, 1);
    assert.deepEqual(roles(f, outsider), []);
    assert.deepEqual(f.applied.map(({ principal }) => principal), [member.root]);
  });

  it("should read again when a set loses its number, and write nothing when it finds what it asked for", async () => {
    const f = await grouped();
    const key = who("key");
    const set = { operation: "set", principals: [{ ...key, roles: ["GroupMember"] }] };
    // The same step, run for a request and for a notice at one moment: the
    // other run writes between this one's reads and its write.
    let crossed = false;
    const result = await main({
      root,
      options: set,
      aggregateFn: async (...args) => {
        const found = await f.aggregateFn(...args);
        if (!crossed && args[0] != root) {
          crossed = true;
          await f.ask("set", set);
        }
        return found;
      },
      logEventsFn: f.logEventsFn,
      commandFn: f.commandFn,
    });
    assert.deepEqual(result, { statusCode: 204 });
    assert.equal(f.writes.length, 1);
    assert.deepEqual(roles(f, key), ["GroupMember"]);
  });

  it("should make no group for a set that names no network", async () => {
    const f = fixture();
    await assert.rejects(f.ask("set", { principals: [{ ...member, roles: [] }] }), {
      statusCode: 404,
    });
    assert.deepEqual(f.writes, []);
  });

  it("should send a record that never reached its principal there again, and answer 202", async () => {
    const f = await grouped();
    f.fixtureState.applies = false;
    await assert.rejects(f.ask("add", named(outsider, ["GroupMember"]), as(admin)));
    assert.deepEqual(roles(f, outsider), []);
    assert.equal(f.writes.length, 1);

    f.fixtureState.applies = true;
    assert.deepEqual(await f.ask("add", named(outsider, ["GroupMember"]), as(admin)), { statusCode: 202 });
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.applied, [{ principal: outsider.root, revision: 0 }]);
    assert.deepEqual(roles(f, outsider), ["GroupMember"]);
    assert.deepEqual(await f.ask("add", named(outsider, ["GroupMember"]), as(admin)), { statusCode: 204 });
  });

  it("should write a new revision when the principal holds something else than its finished record says", async () => {
    const f = await grouped();
    f.held.set(member.root, []);
    assert.deepEqual(await f.ask("add", named(member, ["GroupMember"]), as(admin)), { statusCode: 202 });
    assert.equal(f.writes[0][0].payload.revision, 2);
    assert.deepEqual(roles(f, member), ["GroupMember"]);
  });

  it("should move what one principal holds to another, and its place among the admins", async () => {
    const f = await grouped();
    const account = who("account");
    assert.deepEqual(await f.ask("move", { from: admin, to: account }), { statusCode: 202 });
    assert.equal(f.writes.length, 1);
    assert.deepEqual(roles(f, admin), []);
    assert.deepEqual(roles(f, account), ["GroupMember", "GroupAdmin"]);
    assert.deepEqual(admins(f).sort(), [account.root, other.root].sort());
    // Moved again, there is nothing left to move.
    assert.deepEqual(await f.ask("move", { from: admin, to: account }), { statusCode: 204 });
  });

  it("should move a member's role to a principal that is an admin already and keep both roles", async () => {
    const f = await grouped();
    assert.equal((await f.ask("move", { from: member, to: other })).statusCode, 202);
    assert.deepEqual(roles(f, member), []);
    assert.deepEqual(roles(f, other), ["GroupMember", "GroupAdmin"]);
    assert.deepEqual(admins(f), [admin.root, other.root]);
    assert.deepEqual(await f.ask("move", { from: other, to: other }), { statusCode: 204 });
  });

  it("should set exactly what is named for a group that is there, asking nobody", async () => {
    const f = await grouped();
    const key = who("key");
    assert.equal((await f.ask("set", { principals: [{ ...key, roles: ["GroupMember"] }] })).statusCode, 202);
    assert.deepEqual(roles(f, key), ["GroupMember"]);
    assert.equal((await f.ask("set", { principals: [{ ...other, roles: [] }] })).statusCode, 202);
    assert.deepEqual(roles(f, other), []);
    assert.deepEqual(admins(f), [admin.root]);
    assert.equal((await f.ask("set", { principals: [{ ...other, roles: [] }] })).statusCode, 204);
  });

  it("should refuse what is not one of its operations, and a group that is not there", async () => {
    const f = await grouped();
    for (const operation of [undefined, "bogus"])
      await assert.rejects(f.ask(operation, {}), { statusCode: 400 });
    for (const operation of ["add", "remove", "move"])
      await assert.rejects(
        f.ask(operation, { ...named(member), from: admin, to: other }, as(admin), "no-such-root"),
        { statusCode: 404 }
      );
  });
});
