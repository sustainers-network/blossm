import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
process.env.SERVICE = service;
process.env.NETWORK = network;

const root = "some-group-root";
const who = (name) => ({ root: `${name}-root`, service, network });
const admin = who("admin");
const member = who("member");
const outsider = who("outsider");
const context = { network, principal: admin };
const role = (id, groupRoot = root) => ({
  id,
  subject: { root: groupRoot, domain: "group", service, network },
});
const addRoles = (principal, ids, groupRoot = root) => ({
  domain: "principal",
  service,
  network,
  action: "add-roles",
  root: principal.root,
  payload: { roles: ids.map((id) => role(id, groupRoot)) },
});

// Each principal's roles, and the group's networks and admins. Who is in the
// group is whoever holds a role in it.
const stores = ({
  networks = [network],
  roles = {},
  admins = [admin.root],
} = {}) => {
  const held = {
    [admin.root]: [role("GroupMember"), role("GroupAdmin")],
    [member.root]: [role("GroupMember")],
    ...roles,
  };
  return fake(async (aggregateRoot, { domain } = {}) =>
    domain == "principal"
      ? held[aggregateRoot] && { state: { roles: held[aggregateRoot] } }
      : { state: { networks, admins }, lastEventNumber: 7 }
  );
};
const addAdmins = (admins, groupRoot = root) => ({
  action: "add-admins",
  root: groupRoot,
  // Numbered in a group that exists.
  ...(groupRoot == root && { correctNumber: 8 }),
  payload: { admins },
});
const statusCode = async (args) => {
  try {
    await main(args);
  } catch (e) {
    return e.statusCode;
  }
};

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should add a principal to a group the caller administers", async () => {
    const result = await main({
      payload: { principals: [{ ...outsider, roles: ["GroupMember"] }] },
      root,
      context,
      aggregateFn: stores(),
    });

    expect(result).to.deep.equal({
      events: [addRoles(outsider, ["GroupMember"])],
      response: {},
    });
  });
  it("should make an added admin a member as well", async () => {
    const result = await main({
      payload: { principals: [{ ...outsider, roles: ["GroupAdmin"] }] },
      root,
      context,
      aggregateFn: stores(),
    });

    expect(result.events).to.deep.equal([
      addRoles(outsider, ["GroupMember", "GroupAdmin"]),
      addAdmins([outsider.root]),
    ]);
  });
  it("should give a member only the roles they don't hold yet", async () => {
    const result = await main({
      payload: {
        principals: [{ ...member, roles: ["GroupMember", "GroupAdmin"] }],
      },
      root,
      context,
      aggregateFn: stores(),
    });

    expect(result.events).to.deep.equal([
      addRoles(member, ["GroupAdmin"]),
      addAdmins([member.root]),
    ]);
  });
  it("should give the role again to a listed admin who doesn't hold it", async () => {
    const result = await main({
      payload: { principals: [{ ...member, roles: ["GroupAdmin"] }] },
      root,
      context,
      aggregateFn: stores({ admins: [admin.root, member.root] }),
    });

    expect(result.events).to.deep.equal([addRoles(member, ["GroupAdmin"])]);
  });
  it("should wait for a demotion that hasn't landed before promoting again", async () => {
    // Off the list, and the role is still on its way off.
    const aggregateFn = stores({
      roles: { [member.root]: [role("GroupMember"), role("GroupAdmin")] },
      admins: [admin.root],
    });
    expect(
      await statusCode({
        payload: { principals: [{ ...member, roles: ["GroupAdmin"] }] },
        root,
        context,
        aggregateFn,
      })
    ).to.equal(409);
  });
  it("should refuse an admin by role that the group no longer lists", async () => {
    // Stepped down or put out a moment ago: the role is still on its way off.
    expect(
      await statusCode({
        payload: { principals: [{ ...outsider, roles: ["GroupMember"] }] },
        root,
        context,
        aggregateFn: stores({ admins: ["some-other-admin-root"] }),
      })
    ).to.equal(403);
  });
  it("should return nothing if there is nothing to change", async () => {
    const result = await main({
      payload: { principals: [{ ...member, roles: ["GroupMember"] }] },
      root,
      context,
      aggregateFn: stores(),
    });

    expect(result).to.be.undefined;
  });
  for (const [name, caller, options] of [
    ["a member that isn't an admin", member],
    ["an outsider adding itself", outsider],
    ["an admin of another group", outsider, { roles: { [outsider.root]: [role("GroupAdmin", "some-other-group-root")] } }],
    ["a caller on a network the group isn't in", admin, { networks: ["some.other-network"] }],
    ["a group with no networks", admin, { networks: null }],
  ])
    it(`should refuse ${name}`, async () => {
      expect(
        await statusCode({
          payload: { principals: [{ ...outsider, roles: ["GroupAdmin"] }] },
          root,
          context: { network, principal: caller },
          aggregateFn: stores(options),
        })
      ).to.equal(403);
    });
  it("should make the creator an admin of a new group", async () => {
    const groupRoot = "some-new-group-root";
    replace(deps, "uuid", fake.returns(groupRoot));
    const aggregateFn = fake();
    const result = await main({
      payload: { principals: [{ ...outsider, roles: ["GroupMember"] }] },
      context,
      aggregateFn,
    });

    expect(aggregateFn).to.not.have.been.called;
    expect(result).to.deep.equal({
      events: [
        addRoles(admin, ["GroupMember", "GroupAdmin"], groupRoot),
        addRoles(outsider, ["GroupMember"], groupRoot),
        addAdmins([admin.root], groupRoot),
        {
          action: "add-networks",
          root: groupRoot,
          payload: { networks: [network] },
        },
      ],
      response: {
        receipt: { group: { root: groupRoot, service, network } },
      },
    });
  });
  it("should keep the creator an admin when the payload lists them as a member", async () => {
    const groupRoot = "some-new-group-root";
    replace(deps, "uuid", fake.returns(groupRoot));
    const result = await main({
      payload: { principals: [{ ...admin, roles: ["GroupMember"] }] },
      context,
      aggregateFn: fake(),
    });

    expect(result.events[0]).to.deep.equal(
      addRoles(admin, ["GroupMember", "GroupAdmin"], groupRoot)
    );
    expect(result.events).to.have.length(3);
  });
  it("should take any number of members, a hundred at a time", async () => {
    const batch = (count) =>
      [...Array(count)].map((_, i) => ({
        ...who(`m${i}`),
        roles: ["GroupMember"],
      }));
    for (const groupRoot of [root, undefined]) {
      const args = { root: groupRoot, context, aggregateFn: stores() };
      expect(
        await statusCode({ ...args, payload: { principals: batch(100) } })
      ).to.be.undefined;
      expect(
        await statusCode({ ...args, payload: { principals: batch(101) } })
      ).to.equal(400);
    }
  });
  it("should refuse a principal with no role or an empty part", async () => {
    for (const principal of [
      { ...outsider, roles: [] },
      { ...outsider, root: "", roles: ["GroupMember"] },
      { ...outsider, service: "", roles: ["GroupMember"] },
    ])
      for (const groupRoot of [root, undefined])
        expect(
          await statusCode({
            payload: { principals: [principal] },
            root: groupRoot,
            context,
            aggregateFn: stores(),
          })
        ).to.equal(400);
  });
});
