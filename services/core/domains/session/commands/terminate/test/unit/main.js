import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, fake, replace, useFakeTimers, stub } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();
const root = "some-root";
const context = { session: { root } };

const network = "some-network";
process.env.NETWORK = network;

const terminateEvent = (correctNumber) => ({
  root,
  action: "terminate",
  correctNumber,
  payload: { terminated: deps.stringDate() },
});
const refused = Object.assign(new Error("refused"), { statusCode: 412 });
describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should return successfully", async () => {
    const aggregateFake = fake.returns({ state: {}, lastEventNumber: 3 });
    const logEventsFake = fake.resolves();
    const result = await main({
      context,
      aggregateFn: aggregateFake,
      logEventsFn: logEventsFake,
    });

    expect(result).to.deep.equal({
      statusCode: 202,
      revoke: [{ type: "refresh", network, sameSite: "strict" }],
    });
    expect(logEventsFake).to.have.been.calledOnceWith([terminateEvent(4)]);
  });
  it("should read the session again and retry when its number is taken", async () => {
    const aggregateFake = stub();
    aggregateFake.onCall(0).returns({ state: {}, lastEventNumber: 3 });
    aggregateFake.onCall(1).returns({ state: {}, lastEventNumber: 4 });
    const logEventsFake = stub();
    logEventsFake.onCall(0).rejects(refused);
    logEventsFake.onCall(1).resolves();

    const result = await main({
      context,
      aggregateFn: aggregateFake,
      logEventsFn: logEventsFake,
    });

    expect(result.statusCode).to.equal(202);
    expect(logEventsFake).to.have.been.calledTwice;
    expect(logEventsFake.firstCall).to.have.been.calledWith([terminateEvent(4)]);
    expect(logEventsFake.secondCall).to.have.been.calledWith([terminateEvent(5)]);
  });
  it("should answer 400 without a second write when the session was terminated meanwhile", async () => {
    const aggregateFake = stub();
    aggregateFake.onCall(0).returns({ state: {}, lastEventNumber: 3 });
    aggregateFake
      .onCall(1)
      .returns({ state: { terminated: deps.stringDate() }, lastEventNumber: 4 });
    const logEventsFake = fake.rejects(refused);

    let error;
    try {
      await main({
        context,
        aggregateFn: aggregateFake,
        logEventsFn: logEventsFake,
      });
    } catch (e) {
      error = e;
    }

    expect(error.statusCode).to.equal(400);
    expect(error.message).to.equal("This session has already been terminated.");
    expect(logEventsFake).to.have.been.calledOnce;
  });
  it("should throw a write error that is not 412, and 412 after three tries", async () => {
    const aggregateFake = fake.returns({ state: {}, lastEventNumber: 3 });

    const broken = Object.assign(new Error("broken"), { statusCode: 500 });
    const brokenFake = fake.rejects(broken);
    let error;
    try {
      await main({ context, aggregateFn: aggregateFake, logEventsFn: brokenFake });
    } catch (e) {
      error = e;
    }
    expect(error).to.equal(broken);
    expect(brokenFake).to.have.been.calledOnce;

    const refusedFake = fake.rejects(refused);
    try {
      await main({ context, aggregateFn: aggregateFake, logEventsFn: refusedFake });
    } catch (e) {
      error = e;
    }
    expect(error).to.equal(refused);
    expect(refusedFake).to.have.been.calledThrice;
  });
  it("should throw correctly if aggregate has already been terminated", async () => {
    const aggregateFake = fake.returns({
      state: { terminated: deps.stringDate() },
    });
    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "badRequestError", {
      message: messageFake,
    });
    try {
      await main({ context, aggregateFn: aggregateFake });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "This session has already been terminated."
      );
      expect(e).to.equal(error);
    }
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const aggregateFake = fake.rejects(errorMessage);
    try {
      await main({ context, aggregateFn: aggregateFake });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
});
