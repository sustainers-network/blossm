import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();
const challengeUpgrade = "some-challenge-upgrade";
const code = "some-code";
const hashedCode = "some-hashed-code";
const exp = "some-exp";
const iss = "some-iss";
const aud = "some-aud";
const challenge = {
  code: hashedCode,
  claims: {
    exp,
    iss,
    aud,
  },
};
const payload = {
  code,
};
const contextChallenge = "some-challenge-context";
const sessionRoot = "some-session-root";
const context = {
  challenge: {
    root: contextChallenge,
  },
  session: { root: sessionRoot },
};
const newContext = "some-new-context";
const service = "some-service";
const network = "some-network";
const _tokens = [{ type: "access", value: "some-token" }];
const project = "some-projectl";

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should return successfully", async () => {
    const queued = [{ domain: "account", service: "core", action: "register" }];
    const aggregateFake = fake.returns({
      lastEventNumber: 0,
      state: {
        ...challenge,
        events: queued,
        upgrade: challengeUpgrade,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
      },
    });

    const commandFnFake = fake.returns({
      body: { _tokens, context: newContext },
    });

    const compareFake = fake.returns(true);
    replace(deps, "compare", compareFake);

    const logEventsFnFake = fake.resolves();

    const { thenFn, ...result } = await main({
      payload,
      context,
      aggregateFn: aggregateFake,
      commandFn: commandFnFake,
      logEventsFn: logEventsFnFake,
    });

    expect(logEventsFnFake).to.have.been.calledOnceWith([
      {
        action: "answer",
        correctNumber: 1,
        payload: {
          answered: deps.stringDate(),
          answerNumber: 1,
          events: queued,
          upgrade: challengeUpgrade,
          claims: { exp, iss, aud },
        },
        root: contextChallenge,
      },
    ]);
    expect(result).to.deep.equal({
      afterCommit: {
        rule: "answer.challenge.core",
        event: { root: contextChallenge, number: 1 },
      },
      statusCode: 202,
      revoke: [
        {
          type: "challenge",
          network,
        },
      ],
    });
    expect(aggregateFake).to.have.been.calledWith(contextChallenge);
    expect(compareFake).to.have.been.calledWith(code, hashedCode);

    // Nothing is signed until the work for the stored answer is complete.
    expect(commandFnFake).not.to.have.been.called;
    const principal = { root: "some-principal-root" };
    const account = { root: "some-account-root" };
    const after = await thenFn({
      completion: { payload: { outcome: "completed", principal, account } },
    });
    expect(after).to.deep.equal({
      response: { context: newContext },
      tokens: _tokens,
    });
    expect(commandFnFake).to.have.been.calledOnceWith({
      domain: "session",
      name: "access",
      context: { ...context, principal, account },
      claims: {
        iss,
        exp,
        aud,
      },
    });
  });
  it("should return successfully if upgrade is not provided.", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 0,
      state: {
        code: hashedCode,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
      },
    });

    const compareFake = fake.returns(true);
    replace(deps, "compare", compareFake);
    const commandFnFake = fake();
    const logEventsFnFake = fake.resolves();

    const { thenFn, ...result } = await main({
      payload,
      context,
      aggregateFn: aggregateFake,
      commandFn: commandFnFake,
      logEventsFn: logEventsFnFake,
    });

    expect(
      await thenFn({ completion: { payload: { outcome: "completed" } } })
    ).to.be.undefined;
    expect(commandFnFake).not.to.have.been.called;

    expect(logEventsFnFake).to.have.been.calledOnceWith([
      {
        action: "answer",
        correctNumber: 1,
        payload: {
          answered: deps.stringDate(),
          answerNumber: 1,
        },
        root: contextChallenge,
      },
    ]);
    expect(result).to.deep.equal({
      afterCommit: {
        rule: "answer.challenge.core",
        event: { root: contextChallenge, number: 1 },
      },
      statusCode: 202,
      revoke: [
        {
          type: "challenge",
          network,
        },
      ],
    });
  });
  describe("when a right answer's number is taken", () => {
    const stale = () =>
      Object.assign(new Error("Event number incorrect."), { statusCode: 412 });
    const open = (state = {}) => ({
      lastEventNumber: 0,
      state: {
        ...challenge,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
        ...state,
      },
    });
    // The challenge as each reading finds it. The last is found from then on.
    const readings = (...found) => {
      let read = 0;
      return fake(() => found[Math.min(read++, found.length - 1)]);
    };

    it("should carry on from the answer another right code stored, and use no pickup", async () => {
      const compareFake = fake.returns(true);
      replace(deps, "compare", compareFake);
      const logEventsFnFake = fake.rejects(stale());

      const { thenFn, ...result } = await main({
        payload,
        context,
        aggregateFn: readings(open(), {
          lastEventNumber: 1,
          state: { ...open().state, answered: "some-date", answerNumber: 1 },
        }),
        logEventsFn: logEventsFnFake,
      });

      // Only its own answer was tried: no pickup was counted.
      expect(logEventsFnFake).to.have.been.calledOnce;
      expect(compareFake).to.have.been.calledOnce;
      expect(thenFn).to.be.a("function");
      expect(result).to.deep.equal({
        afterCommit: {
          rule: "answer.challenge.core",
          event: { root: contextChallenge, number: 1 },
        },
        statusCode: 202,
        revoke: [{ type: "challenge", network }],
      });
    });
    it("should write at the next number after a wrong guess took it", async () => {
      replace(deps, "compare", fake.returns(true));
      const logEventsFnFake = fake(async ([{ correctNumber }]) => {
        if (correctNumber == 1) throw stale();
      });

      const result = await main({
        payload,
        context,
        aggregateFn: readings(open(), { ...open({ attempts: 1 }), lastEventNumber: 1 }),
        logEventsFn: logEventsFnFake,
      });

      expect(logEventsFnFake).to.have.been.calledTwice;
      expect(logEventsFnFake.secondCall.args[0][0]).to.include({
        action: "answer",
        correctNumber: 2,
      });
      expect(result.afterCommit.event).to.deep.equal({
        root: contextChallenge,
        number: 2,
      });
    });
    it("should refuse it once the wrong guesses that took its number used up the attempts, or the code expired", async () => {
      replace(deps, "compare", fake.returns(true));
      for (const [state, message] of [
        [{ attempts: 5 }, "This code has been tried too many times."],
        [
          { expires: deps.moment().subtract(1, "s").toDate().toISOString() },
          "This code expired.",
        ],
      ]) {
        const logEventsFnFake = fake.rejects(stale());
        try {
          await main({
            payload,
            context,
            aggregateFn: readings(open(), { ...open(state), lastEventNumber: 1 }),
            logEventsFn: logEventsFnFake,
          });
          throw new Error("should not get here");
        } catch (e) {
          expect(e.message).to.equal(message);
        }
        expect(logEventsFnFake).to.have.been.calledOnce;
      }
    });
    it("should pass on a third refused number, and any other failure at once", async () => {
      replace(deps, "compare", fake.returns(true));
      for (const [statusCode, calls] of [
        [412, 3],
        [500, 1],
      ]) {
        const failure = Object.assign(new Error("some-error"), { statusCode });
        const logEventsFnFake = fake.rejects(failure);
        try {
          await main({
            payload,
            context,
            aggregateFn: fake.returns(open()),
            logEventsFn: logEventsFnFake,
          });
          throw new Error("should not get here");
        } catch (e) {
          expect(e).to.equal(failure);
        }
        expect(logEventsFnFake).to.have.callCount(calls);
      }
    });
  });
  it("should count a pickup, then point at the stored answer, when the challenge is already answered", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: {
        ...challenge,
        answered: "2020-01-03T00:02:13.000Z",
        answerNumber: 3,
        attempts: 5,
        pickupAttempts: 4,
        expires: deps.moment().subtract(1, "h").toDate().toISOString(),
      },
    });
    const order = [];
    replace(deps, "compare", fake(async () => order.push("compare")));
    const logEventsFnFake = fake(async () => order.push("pickup"));

    const { thenFn, ...result } = await main({
      payload,
      context,
      aggregateFn: aggregateFake,
      logEventsFn: logEventsFnFake,
      generateRootFn: fake.returns("some-attempt-id"),
    });

    expect(thenFn).to.be.a("function");
    expect(result).to.deep.equal({
      afterCommit: {
        rule: "answer.challenge.core",
        event: { root: contextChallenge, number: 3 },
      },
      statusCode: 202,
      revoke: [{ type: "challenge", network }],
    });
    // Counted before the code is compared.
    expect(order).to.deep.equal(["pickup", "compare"]);
    expect(logEventsFnFake).to.have.been.calledOnceWith([
      {
        root: contextChallenge,
        action: "pickup",
        correctNumber: 5,
        payload: { attemptId: "some-attempt-id" },
      },
    ]);
  });
  it("should not compare the code of an answered challenge when its pickup can't be counted", async () => {
    const compareFake = fake.returns(true);
    replace(deps, "compare", compareFake);
    const failure = new Error("Event number incorrect.");

    try {
      await main({
        payload,
        context,
        aggregateFn: fake.returns({
          lastEventNumber: 2,
          state: { ...challenge, answered: "some-time", answerNumber: 1 },
        }),
        logEventsFn: fake.rejects(failure),
        generateRootFn: fake.returns("some-attempt-id"),
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e).to.equal(failure);
      expect(compareFake).to.not.have.been.called;
    }
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const aggregateFake = fake.rejects(errorMessage);
    try {
      await main({ payload, context, aggregateFn: aggregateFake });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
  it("should throw correctly if a challenge is with the wrong code", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 0,
      state: {
        ...challenge,
        code: "bogus",
        expires: deps.moment().add(1, "m").toDate().toISOString(),
      },
    });

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "invalidArgumentError", {
      message: messageFake,
    });
    
    const compareFake = fake.returns(false);
    replace(deps, "compare", compareFake);

    const logEventsFnFake = fake.resolves();
    const attemptId = "some-attempt-id";

    try {
      await main({
        payload,
        context,
        aggregateFn: aggregateFake,
        logEventsFn: logEventsFnFake,
        generateRootFn: fake.returns(attemptId),
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(logEventsFnFake).to.have.been.calledOnceWith([
        {
          root: contextChallenge,
          action: "fail",
          correctNumber: 1,
          payload: { attemptId },
        },
      ]);
      expect(messageFake).to.have.been.calledWith("This code is wrong.", {
        info: { reason: "wrong" },
      });
      expect(e).to.equal(error);
    }
  });
  it("should not say the code is wrong if the failed attempt isn't recorded", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 0,
      state: {
        ...challenge,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
      },
    });

    const messageFake = fake.returns("some-error");
    replace(deps, "invalidArgumentError", {
      message: messageFake,
    });
    replace(deps, "compare", fake.returns(false));

    const failure = new Error("Event number incorrect.");

    try {
      await main({
        payload,
        context,
        aggregateFn: aggregateFake,
        logEventsFn: fake.rejects(failure),
        generateRootFn: fake.returns("some-attempt-id"),
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e).to.equal(failure);
      expect(messageFake).to.not.have.been.called;
    }
  });
  it("should throw correctly if a challenge has too many failed attempts", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 5,
      state: {
        ...challenge,
        attempts: 5,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
      },
    });

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "invalidArgumentError", {
      message: messageFake,
    });

    const compareFake = fake.returns(true);
    replace(deps, "compare", compareFake);

    try {
      await main({ payload, context, aggregateFn: aggregateFake });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "This code has been tried too many times.",
        {
          info: { reason: "attempts" },
        }
      );
      expect(compareFake).to.not.have.been.called;
      expect(e).to.equal(error);
    }
  });
  it("should throw correctly if a challenge is expired", async () => {
    const aggregateFake = fake.returns({
      lastEventNumber: 0,
      state: {
        ...challenge,
        expires: deps.moment().subtract(1, "s").toDate().toISOString(),
      },
    });

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "invalidArgumentError", {
      message: messageFake,
    });

    const compareFake = fake.returns(true);
    replace(deps, "compare", compareFake);

    try {
      await main({
        payload,
        context,
        aggregateFn: aggregateFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith("This code expired.", {
        info: { reason: "expired" },
      });
      expect(compareFake).to.not.have.been.called;
      expect(e).to.equal(error);
    }
  });
});
