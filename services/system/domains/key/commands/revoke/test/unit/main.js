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
  const removeRole = {
    domain: "principal",
    service: "core",
    action: "remove-roles",
    root: principal.root,
    payload: {
      roles: [{ id: "NodeNetwork", subject: { ...node, domain: "node" } }],
    },
  };
  // What the owner of a group's principals is asked once the events are
  // written: that the key's principal hold nothing in the scene's group.
  const reconciled = async (thenFn, commandFn) => {
    expect(commandFn).to.not.have.been.called;
    expect(await thenFn()).to.be.undefined;
    expect(commandFn).to.have.been.calledOnceWith({
      domain: "group",
      service: group.service,
      name: "change-principals",
      root: group.root,
      options: { operation: "set", principals: [{ ...principal, roles: [] }] },
    });
  };
  it("should revoke the key, take away its role over the node, and then its place in the group", async () => {
    const aggregateFn = fake.resolves(key());
    const commandFn = fake.resolves({ statusCode: 202 });
    const { thenFn, ...result } = await main({ root, context, aggregateFn, commandFn });

    expect(aggregateFn).to.have.been.calledWith(root);
    expect(result).to.deep.equal({
      events: [
        {
          action: "revoke",
          root,
          correctNumber: 1,
          payload: { revoked: new Date().toISOString() },
        },
        removeRole,
      ],
    });
    await reconciled(thenFn, commandFn);
  });
  it("should take away what the key held again if the key is already revoked", async () => {
    // An earlier attempt can have revoked the key and failed before the
    // rest was done.
    const aggregateFn = fake.resolves(key({ revoked: "2020-01-01T00:00:00.000Z" }));
    const commandFn = fake.resolves({ statusCode: 204 });
    const { thenFn, events } = await main({ root, context, aggregateFn, commandFn });
    expect(events).to.deep.equal([removeRole]);
    await reconciled(thenFn, commandFn);
  });
  it("should fail when the group's owner does, so that revoking again finishes it", async () => {
    const refusal = Object.assign(new Error("Event number incorrect."), { statusCode: 412 });
    const { thenFn } = await main({
      root,
      context,
      aggregateFn: fake.resolves(key()),
      commandFn: fake.rejects(refusal),
    });
    let thrown;
    try {
      await thenFn();
    } catch (e) {
      thrown = e;
    }
    expect(thrown).to.equal(refusal);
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
