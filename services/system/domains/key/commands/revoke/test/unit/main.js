import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, useFakeTimers } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const root = "some-key-root";
const node = { root: "some-node-root", service: "system", network: "some.network" };
const group = { root: "some-group-root", service: "core", network: "some.network" };
const context = { domain: "node", node, group };
const principal = { root: "some-key-principal-root", service: "core", network: "some.network" };
const key = (state = {}) => ({
  lastEventNumber: 0,
  state: { domain: { ...node, name: "node" }, principal, ...state },
});
const statusCode = async (args) => {
  try {
    await main(args);
  } catch (e) {
    return e.statusCode;
  }
};

let clock;
describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(Date.now());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should revoke the key and take away its role", async () => {
    const aggregateFn = fake.resolves(key());
    const result = await main({ root, context, aggregateFn });

    expect(aggregateFn).to.have.been.calledWith(root);
    expect(result).to.deep.equal({
      events: [
        {
          action: "revoke",
          root,
          correctNumber: 1,
          payload: { revoked: new Date().toISOString() },
        },
        {
          domain: "principal",
          service: "core",
          action: "remove-roles",
          root: principal.root,
          payload: {
            roles: [
              { id: "NodeNetwork", subject: { ...node, domain: "node" } },
              { id: "GroupMember", subject: { ...group, domain: "group" } },
              { id: "GroupAdmin", subject: { ...group, domain: "group" } },
            ],
          },
        },
        {
          domain: "group",
          service: group.service,
          network: group.network,
          action: "remove-admins",
          root: group.root,
          payload: { admins: [principal.root] },
        },
      ],
    });
  });
  it("should only resend the role removal if the key is already revoked", async () => {
    // An earlier attempt can have revoked the key and failed before the
    // removal was queued.
    const aggregateFn = fake.resolves(key({ revoked: "2020-01-01T00:00:00.000Z" }));
    const { events } = await main({ root, context, aggregateFn });
    expect(events.map((event) => event.action)).to.deep.equal([
      "remove-roles",
      "remove-admins",
    ]);
    expect(events[0].payload.roles[0].id).to.equal("NodeNetwork");
    expect(events[0].correctNumber).to.be.undefined;
  });
  it("should refuse a key of another node", async () => {
    expect(
      await statusCode({
        root,
        context,
        aggregateFn: fake.resolves(
          key({ domain: { ...node, name: "node", root: "some-other-node-root" } })
        ),
      })
    ).to.equal(403);
  });
});
