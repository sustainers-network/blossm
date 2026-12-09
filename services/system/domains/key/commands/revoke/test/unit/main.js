import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, useFakeTimers } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const rule = "revoke.key.system";
const root = "some-key-root";
const node = { root: "some-node-root", service: "system", network: "some.network" };
const group = { root: "some-group-root", service: "core", network: "some.network" };
const context = { domain: "node", node, group };
const principal = { root: "some-key-principal-root", service: "core", network: "some.network" };
const key = (state = {}) => ({
  lastEventNumber: 1,
  state: { domain: { ...node, name: "node" }, principal, ...state },
});
const cleanup = { number: 2, principal, node, group };
const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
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
  it("should revoke the key with what is to be taken away, and nothing else, and go on from that event", async () => {
    const aggregateFn = fake.resolves(key());
    const commandFn = fake();
    const logEventsFn = fake();
    const result = await main({
      root,
      // What the token holds besides is not kept.
      context: {
        ...context,
        node: { ...node, extra: "some-extra" },
        group: { ...group, extra: "some-extra" },
      },
      aggregateFn,
      commandFn,
      logEventsFn,
    });

    expect(aggregateFn).to.have.been.calledWith(root);
    expect(result).to.deep.equal({
      events: [
        {
          action: "revoke",
          root,
          correctNumber: 2,
          payload: { revoked: new Date().toISOString(), cleanup },
        },
      ],
      afterCommit: { rule, event: 0 },
    });
    // The request itself takes nothing away: the run for the stored event does.
    expect(commandFn).to.not.have.been.called;
    expect(logEventsFn).to.not.have.been.called;
  });
  it("should go on from the stored revocation, and write nothing, if the key is already revoked", async () => {
    const commandFn = fake();
    const logEventsFn = fake();
    for (const state of [
      // Revoked, with what it held still to be taken away.
      { revoked: "2020-01-01T00:00:00.000Z", cleanup },
      // And with that done.
      { revoked: "2020-01-01T00:00:00.000Z", cleanup, cleaned: "some-hash" },
    ])
      expect(
        await main({
          root,
          context,
          aggregateFn: fake.resolves({ ...key(state), lastEventNumber: 7 }),
          commandFn,
          logEventsFn,
        })
      ).to.deep.equal({ afterCommit: { rule, event: { root, number: 2 } } });
    expect(commandFn).to.not.have.been.called;
    expect(logEventsFn).to.not.have.been.called;
  });
  it("should refuse a key of another node, revoked or not", async () => {
    for (const state of [{}, { revoked: "2020-01-01T00:00:00.000Z", cleanup }])
      expect(
        (
          await thrownBy(() =>
            main({
              root,
              context,
              aggregateFn: fake.resolves(
                key({
                  ...state,
                  domain: { ...node, name: "node", root: "some-other-node-root" },
                })
              ),
            })
          )
        ).statusCode
      ).to.equal(403);
  });

  // The run for a stored `revoke` event, by the request and by its notice.
  describe("for a stored revoke event", () => {
    const id = "some-revoke-event-hash";
    const source = {
      hash: id,
      headers: { root, number: 2, action: "revoke" },
      payload: { revoked: "2020-01-01T00:00:00.000Z", cleanup },
    };
    const run = (fns) =>
      main({
        operation: { id, rule, source },
        // The event's own context is not what is read.
        context: {},
        aggregateFn: fake.throws(new Error("nothing is read")),
        ...fns,
      });
    it("should take away the role over the node, then the place in the group, then finish, each as a named step", async () => {
      const order = [];
      const logEventsFn = fake(async () => order.push("node-role"));
      const commandFn = fake(async () => order.push("group-membership"));
      const result = await run({ logEventsFn, commandFn });

      expect(logEventsFn).to.have.been.calledOnceWith(
        [
          {
            domain: "principal",
            service: "core",
            action: "remove-roles",
            root: principal.root,
            payload: {
              roles: [{ id: "NodeNetwork", subject: { ...node, domain: "node" } }],
            },
          },
        ],
        { step: "node-role" }
      );
      expect(commandFn).to.have.been.calledOnceWith({
        domain: "group",
        service: group.service,
        name: "change-principals",
        root: group.root,
        options: { operation: "set", principals: [{ ...principal, roles: [] }] },
        step: "group-membership",
      });
      expect(order).to.deep.equal(["node-role", "group-membership"]);
      expect(result).to.deep.equal({
        events: [
          {
            action: "complete-revocation",
            root,
            correctNumber: 3,
            payload: { cleaned: id },
          },
        ],
      });
    });
    it("should stop at a step that fails, and answer no completion", async () => {
      const failure = new Error("not reached");
      const commandFn = fake();
      expect(
        await thrownBy(() => run({ logEventsFn: fake.rejects(failure), commandFn }))
      ).to.equal(failure);
      expect(commandFn).to.not.have.been.called;
      expect(
        await thrownBy(() =>
          run({ logEventsFn: fake.resolves(), commandFn: fake.rejects(failure) })
        )
      ).to.equal(failure);
    });
  });
});
