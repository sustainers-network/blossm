import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
process.env.SERVICE = service;
process.env.NETWORK = network;

const root = "some-group-root";
const who = (name) => ({ root: `${name}-root`, service, network });
const admin = who("admin");
const otherAdmin = who("other-admin");
const member = who("member");
const outsider = who("outsider");
const role = (id, groupRoot = root, domain = "group") => ({
  id,
  subject: { root: groupRoot, domain, service, network },
});
const otherRoles = [
  role("GroupAdmin", "some-other-group-root"),
  role("AccountAdmin", root, "account"),
];

const stores = ({
  networks = [network],
  roles = {},
  admins = [admin.root, otherAdmin.root],
} = {}) => {
  const held = {
    [admin.root]: [role("GroupMember"), role("GroupAdmin")],
    [otherAdmin.root]: [role("GroupMember"), role("GroupAdmin"), ...otherRoles],
    [member.root]: [role("GroupMember"), ...otherRoles],
    ...roles,
  };
  return fake(async (aggregateRoot, { domain } = {}) =>
    domain == "principal"
      ? held[aggregateRoot] && { state: { roles: held[aggregateRoot] } }
      : { state: { networks, admins }, lastEventNumber: 7 }
  );
};
const run = (caller, principals, options) =>
  main({
    payload: { principals },
    root,
    context: { network, principal: caller },
    aggregateFn: stores(options),
  });
const statusCode = async (...args) => {
  try {
    await run(...args);
  } catch (e) {
    return e.statusCode;
  }
};
const removed = (principal, ids) => [
  {
    domain: "principal",
    service,
    network,
    action: "remove-roles",
    root: principal.root,
    payload: { roles: ids.map((id) => role(id)) },
  },
  // On the group's next event number, so concurrent changes can't both land.
  {
    action: "remove-admins",
    root,
    correctNumber: 8,
    payload: { admins: [principal.root] },
  },
];

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should let an admin remove a member, with every role for this group and no other", async () => {
    expect((await run(admin, [member])).events).to.deep.equal(
      removed(member, ["GroupMember", "GroupAdmin"])
    );
  });
  it("should let an admin remove another admin", async () => {
    expect((await run(admin, [otherAdmin])).events).to.deep.equal(
      removed(otherAdmin, ["GroupMember", "GroupAdmin"])
    );
  });
  it("should let an admin make another admin a member again", async () => {
    expect(
      (await run(admin, [{ ...otherAdmin, roles: ["GroupAdmin"] }])).events
    ).to.deep.equal(removed(otherAdmin, ["GroupAdmin"]));
    // A member has no admin role to lose.
    expect(await run(admin, [{ ...member, roles: ["GroupAdmin"] }])).to.be
      .undefined;
  });
  it("should refuse an admin by role that the group no longer lists", async () => {
    // Put out or stepped down a moment ago: the role is still on its way
    // off. This is what stops two admins from removing each other.
    expect(
      await statusCode(otherAdmin, [admin], { admins: [admin.root] })
    ).to.equal(403);
  });
  it("should wait for a promotion that hasn't landed before changing that admin", async () => {
    // Listed, and the role is still on its way.
    const options = { admins: [admin.root, member.root, outsider.root] };
    for (const target of [{ ...member, roles: ["GroupAdmin"] }, member, outsider])
      expect(await statusCode(admin, [target], options)).to.equal(409);
  });
  it("should take the role again from someone off the list who still holds it", async () => {
    const options = { admins: [admin.root] };
    expect(
      (await run(admin, [{ ...otherAdmin, roles: ["GroupAdmin"] }], options))
        .events
    ).to.deep.equal(removed(otherAdmin, ["GroupAdmin"]));
  });
  it("should change nothing when no role is named in a list of roles", async () => {
    expect(await run(admin, [{ ...otherAdmin, roles: [] }])).to.be.undefined;
  });
  it("should let a member leave", async () => {
    expect((await run(member, [member])).events).to.deep.equal(
      removed(member, ["GroupMember", "GroupAdmin"])
    );
  });
  it("should return nothing if the principal isn't in the group", async () => {
    expect(await run(admin, [outsider])).to.be.undefined;
  });
  it("should refuse an admin removing themselves", async () => {
    expect(await statusCode(admin, [admin])).to.equal(403);
    expect(await statusCode(admin, [member, admin])).to.equal(403);
    // Nor by naming themselves with another service or network.
    expect(
      await statusCode(admin, [{ ...admin, service: "some-other-service" }])
    ).to.equal(403);
    expect(
      await statusCode(admin, [{ ...admin, network: "some.other-network" }])
    ).to.equal(403);
    // Nor step down on their own.
    expect(
      await statusCode(admin, [{ ...admin, roles: ["GroupAdmin"] }])
    ).to.equal(403);
  });
  it("should refuse a member removing someone else", async () => {
    expect(await statusCode(member, [admin])).to.equal(403);
    expect(await statusCode(member, [member, otherAdmin])).to.equal(403);
  });
  it("should refuse a caller that isn't a member", async () => {
    expect(await statusCode(outsider, [member])).to.equal(403);
    expect(await statusCode(outsider, [outsider])).to.equal(403);
    // A role in another group isn't enough.
    expect(
      await statusCode(outsider, [member], {
        roles: {
          [outsider.root]: [role("GroupAdmin", "some-other-group-root")],
        },
      })
    ).to.equal(403);
  });
  it("should refuse a caller on a network the group isn't in", async () => {
    expect(
      await statusCode(admin, [member], { networks: ["some.other-network"] })
    ).to.equal(403);
    expect(await statusCode(admin, [member], { networks: null })).to.equal(
      403
    );
  });
});
