import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, stub, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const node = { root: "some-node-root", service: "system", network: "some.network" };
const context = { domain: "node", node };
const network = "some.node-network";
// A node whose registration is finished: `register`, then `complete`, which
// names the event it finished and gives the node its scene.
const source = "some-register-event-hash";
const scene = { root: "some-scene-root", service: "core", network: "some.network" };
const aggregateFn = (state = {}) =>
  fake.resolves({ lastEventNumber: 1, state: { network, source, scene, ...state } });
const run = async (records, options = {}) => {
  const resolveTxt =
    records instanceof Error ? fake.rejects(records) : fake.resolves(records);
  replace(deps, "resolveTxt", resolveTxt);
  const logEventsFn = fake.resolves();
  let result, error;
  try {
    result = await main({
      context,
      aggregateFn: aggregateFn(options.state),
      logEventsFn,
      ...options.args,
    });
  } catch (e) {
    error = e;
  }
  return {
    result,
    error,
    resolveTxt,
    logEventsFn: options.args?.logEventsFn || logEventsFn,
  };
};

let clock;
describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(Date.now());
    delete process.env.NODE_ENV;
  });
  afterEach(() => {
    clock.restore();
    restore();
    delete process.env.NODE_ENV;
  });
  it("should verify a node its network's DNS names", async () => {
    const { result, resolveTxt, logEventsFn } = await run([
      ["v=spf1 -all"],
      // A value split in two chunks.
      ["blossm-node=some-", "node-root"],
    ]);
    expect(resolveTxt).to.have.been.calledWith("_blossm.some.node-network");
    expect(logEventsFn).to.have.been.calledOnceWith([
      {
        action: "verify",
        root: node.root,
        correctNumber: 2,
        payload: { verified: new Date().toISOString() },
      },
    ]);
    expect(result).to.deep.equal({ statusCode: 202, response: { network } });
  });
  it("should refuse when the DNS names another node, nothing, or fails", async () => {
    for (const records of [
      [["blossm-node=some-other-node-root"]],
      [["blossm-node=some-node-root-and-more"]],
      [],
      new Error("ENOTFOUND"),
    ]) {
      const { error } = await run(records);
      expect(error.statusCode).to.equal(400);
      expect(error.toJSON().info).to.deep.equal({
        record: "_blossm.some.node-network",
        type: "TXT",
        value: "blossm-node=some-node-root",
      });
      restore();
    }
  });
  it("should answer the network alone, and write nothing, if the node is already verified", async () => {
    const { result, resolveTxt, logEventsFn } = await run([], {
      state: { verified: "2020-01-01T00:00:00.000Z" },
    });
    expect(result).to.deep.equal({ response: { network } });
    expect(resolveTxt).to.not.have.been.called;
    expect(logEventsFn).to.not.have.been.called;
  });
  it("should refuse a node whose registration isn't finished, before any lookup", async () => {
    const { error, resolveTxt } = await run([["blossm-node=some-node-root"]], {
      state: { source: undefined, scene: undefined },
    });
    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "registering" });
    expect(resolveTxt).to.not.have.been.called;
  });
  describe("when the node's number is taken", () => {
    const stale = () =>
      Object.assign(new Error("Event number incorrect."), { statusCode: 412 });
    // The node as each attempt finds it. The last is found from then on.
    const readings = (...states) => {
      let attempt = 0;
      return async (root) =>
        aggregateFn(states[Math.min(attempt++, states.length - 1)])(root);
    };

    it("should answer as for a verified node when another verify took it", async () => {
      const { result, logEventsFn } = await run([["blossm-node=some-node-root"]], {
        args: {
          aggregateFn: readings({}, { verified: "some-date" }),
          logEventsFn: fake.rejects(stale()),
        },
      });
      expect(result).to.deep.equal({ response: { network } });
      expect(logEventsFn).to.have.been.calledOnce;
    });
    it("should ask the DNS again and write again when the node is still not verified", async () => {
      const logEventsFn = stub().onFirstCall().rejects(stale()).resolves();
      const { result, resolveTxt } = await run([["blossm-node=some-node-root"]], {
        args: { logEventsFn },
      });
      expect(result).to.deep.equal({ statusCode: 202, response: { network } });
      expect(resolveTxt).to.have.been.calledTwice;
      expect(logEventsFn).to.have.been.calledTwice;
    });
    it("should pass on a third refused number, and any other failure at once", async () => {
      const refused = await run([["blossm-node=some-node-root"]], {
        args: { logEventsFn: fake.rejects(stale()) },
      });
      expect(refused.error.statusCode).to.equal(412);
      expect(refused.logEventsFn).to.have.been.calledThrice;
      restore();

      const failure = new Error("the store was not reached");
      const failed = await run([["blossm-node=some-node-root"]], {
        args: { logEventsFn: fake.rejects(failure) },
      });
      expect(failed.error).to.equal(failure);
      expect(failed.logEventsFn).to.have.been.calledOnce;
    });
  });
  it("should skip the lookup on a local network", async () => {
    process.env.NODE_ENV = "local";
    const { resolveTxt, logEventsFn } = await run([]);
    expect(resolveTxt).to.not.have.been.called;
    expect(logEventsFn.firstCall.args[0][0].action).to.equal("verify");
  });
  it("should time out a hanging DNS lookup and refuse with 400", async () => {
    replace(deps, "resolveTxt", () => new Promise(() => {}));
    const logEventsFn = fake.resolves();
    let error;
    const pending = main({
      context,
      aggregateFn: aggregateFn(),
      logEventsFn,
    }).catch((e) => {
      error = e;
    });
    await clock.tickAsync(5000);
    await pending;
    expect(error.statusCode).to.equal(400);
    expect(logEventsFn).to.not.have.been.called;
  });
  it("should re-verify DNS and emit verify for a suspended or grace-period failing node", async () => {
    const { result, logEventsFn } = await run([["blossm-node=some-node-root"]], {
      state: {
        verified: "2026-12-01T00:00:00.000Z",
        verificationFailingSince: "2026-12-02T00:00:00.000Z",
        suspended: "2026-12-10T00:00:00.000Z",
      },
    });
    expect(result.statusCode).to.equal(202);
    expect(logEventsFn).to.have.been.calledOnce;
    expect(logEventsFn.firstCall.args[0][0].action).to.equal("verify");
  });
});
