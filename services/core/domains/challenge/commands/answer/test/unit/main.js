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
    // The challenge's cookie is cleared with the answer, and not before.
    expect(after).to.deep.equal({
      response: { context: newContext },
      tokens: _tokens,
      revoke: [{ type: "challenge", network }],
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
    ).to.deep.equal({ revoke: [{ type: "challenge", network }] });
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

  describe("a second proof", () => {
    const account = { root: "some-account-root" };
    const required = { method: "password" };
    const live = (state) => ({
      lastEventNumber: 0,
      state: {
        ...challenge,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
        ...state,
      },
    });
    const thrownBy = async (args) => {
      try {
        await main({ context, ...args });
      } catch (e) {
        return e;
      }
    };

    it("should keep the second proof its challenge asks for in the answer, and then hand out that challenge's token with no access token and no revoke", async () => {
      replace(deps, "compare", fake.returns(true));
      const logEventsFn = fake.resolves();
      const next = { root: "some-factor-root" };
      const commandFn = fake.resolves({
        body: {
          _tokens: [{ type: "challenge", value: "some-factor-token" }],
          receipt: { challenge: next },
          required,
        },
      });

      const { thenFn } = await main({
        payload,
        context,
        aggregateFn: fake.returns(live({ required, upgrade: { account } })),
        commandFn,
        logEventsFn,
      });

      expect(logEventsFn.firstCall.args[0][0].payload.required).to.deep.equal(
        required
      );
      const after = await thenFn({
        completion: { payload: { outcome: "next-factor" } },
      });
      expect(after).to.deep.equal({
        response: { receipt: { challenge: next }, required },
        tokens: [{ type: "challenge", value: "some-factor-token" }],
      });
      expect(commandFn).to.have.been.calledOnceWith({
        domain: "challenge",
        name: "issue-factor",
        options: { proof: contextChallenge },
      });
    });

    it("should end an answer whose challenge asks for a second proof as next-factor, with nothing written and the session given nothing", async () => {
      const commandFn = fake();
      const logEventsFn = fake();

      const result = await main({
        operation: {
          id: "some-answer-hash",
          source: {
            headers: { root: contextChallenge },
            payload: {
              required,
              upgrade: { account },
              events: [{ domain: "principal", service, action: "add-roles" }],
            },
          },
        },
        context,
        commandFn,
        logEventsFn,
      });

      expect(result).to.deep.equal({
        events: [
          {
            action: "complete",
            root: contextChallenge,
            payload: { source: "some-answer-hash", outcome: "next-factor" },
          },
        ],
      });
      expect(commandFn).to.not.have.been.called;
      expect(logEventsFn).to.not.have.been.called;
    });

    it("should take the account's password for a challenge answered with one, and write no password", async () => {
      const compare = fake.resolves(true);
      replace(deps, "compare", compare);
      const logEventsFn = fake.resolves();
      const aggregateFn = fake((asked, { domain } = {}) =>
        domain == "account"
          ? { state: { password: "some-password-hash" } }
          : live({ code: undefined, method: "password", upgrade: { account } })
      );

      const result = await main({
        payload: { password: "some-password" },
        context,
        aggregateFn,
        logEventsFn,
      });

      expect(result.statusCode).to.equal(202);
      expect(aggregateFn).to.have.been.calledWith(account.root, {
        domain: "account",
      });
      expect(compare).to.have.been.calledOnceWith(
        "some-password",
        "some-password-hash"
      );
      expect(logEventsFn.firstCall.args[0][0].action).to.equal("answer");
      expect(JSON.stringify(logEventsFn.args)).to.not.include("some-password");
    });

    it("should count a wrong password, a password over 72 bytes and a code sent in a password's place as wrong answers", async () => {
      for (const [sent, matches] of [
        [{ password: "some-wrong-password" }, false],
        // bcrypt would find it right: it reads the first 72 bytes only.
        [{ password: "a".repeat(73) }, true],
        [{ code }, true],
        [{}, true],
      ]) {
        replace(deps, "compare", fake.resolves(matches));
        const logEventsFn = fake.resolves();

        const error = await thrownBy({
          payload: sent,
          aggregateFn: fake((asked, { domain } = {}) =>
            domain == "account"
              ? { state: { password: "some-password-hash" } }
              : live({ code: undefined, method: "password", upgrade: { account } })
          ),
          logEventsFn,
          generateRootFn: fake.returns("some-attempt-id"),
        });

        expect(error.statusCode).to.equal(409);
        expect(error.message).to.equal("This password is wrong.");
        expect(error.toJSON().info).to.deep.equal({ reason: "wrong" });
        expect(logEventsFn.firstCall.args[0][0].action).to.equal("fail");
        restore();
      }
    });

    it("should count a password sent for a challenge answered with a code as a wrong code, with nothing compared", async () => {
      const compare = fake.resolves(true);
      replace(deps, "compare", compare);
      const logEventsFn = fake.resolves();

      const error = await thrownBy({
        payload: { password: "some-password" },
        aggregateFn: fake.returns(live()),
        logEventsFn,
        generateRootFn: fake.returns("some-attempt-id"),
      });

      expect(error.message).to.equal("This code is wrong.");
      expect(compare).to.not.have.been.called;
      expect(logEventsFn.firstCall.args[0][0].action).to.equal("fail");
    });
  });

  describe("a second proof that was counted when its challenge was made", () => {
    const account = { root: "some-account-root" };
    const factorFlow = { root: "some-flow-root", requestId: "some-request-id" };
    const live = (state) => ({
      lastEventNumber: 0,
      state: {
        ...challenge,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
        factorFlow,
        ...state,
      },
    });
    // What `challenge.requests` is asked, to take the count back.
    const release = {
      domain: "challenge",
      name: "requests",
      options: { operation: "release", reservation: factorFlow },
    };

    it("should have the count taken back by its id when it is answered right, before the answer is written", async () => {
      for (const [sent, state] of [
        [payload, {}],
        [
          { password: "some-password" },
          { code: undefined, method: "password", upgrade: { account } },
        ],
      ]) {
        replace(deps, "compare", fake.resolves(true));
        const logEventsFn = fake.resolves();
        const commandFn = fake.resolves({ statusCode: 204 });

        const result = await main({
          payload: sent,
          context,
          aggregateFn: fake((asked, { domain } = {}) =>
            domain == "account"
              ? { state: { password: "some-password-hash" } }
              : live(state)
          ),
          commandFn,
          logEventsFn,
        });

        expect(result.statusCode).to.equal(202);
        expect(commandFn).to.have.been.calledOnceWith(release);
        expect(commandFn).to.have.been.calledBefore(logEventsFn);
        expect(logEventsFn).to.have.been.calledOnce;
        expect(logEventsFn.firstCall.args[0][0].action).to.equal("answer");
        restore();
      }
    });

    it("should have the count taken back for a code of an authenticator app that is found right", async () => {
      const logEventsFn = fake.resolves();
      replace(deps, "hash", fake.resolves("some-hash-of-the-code"));
      const commandFn = fake(async ({ name }) =>
        name == "requests"
          ? { statusCode: 204 }
          : {
              body: {
                number: 3,
                proof: { action: "record-totp-step", payload: { totpStep: 7 } },
              },
            }
      );

      await main({
        payload,
        context,
        aggregateFn: fake.returns(
          live({
            code: undefined,
            method: "app",
            factorAccount: { root: account.root, service: "core" },
          })
        ),
        commandFn,
        logEventsFn,
      });

      expect(commandFn.secondCall.args).to.deep.equal([release]);
      expect(logEventsFn.firstCall.args[0][0].action).to.equal("answer");
    });

    it("should leave it counted for a wrong answer", async () => {
      replace(deps, "compare", fake.resolves(false));
      const logEventsFn = fake.resolves();
      const commandFn = fake();

      try {
        await main({
          payload,
          context,
          aggregateFn: fake.returns(live()),
          commandFn,
          logEventsFn,
          generateRootFn: fake.returns("some-attempt-id"),
        });
      } catch {
        // Wrong.
      }

      expect(commandFn).to.not.have.been.called;
      expect(logEventsFn).to.have.been.calledOnce;
      expect(logEventsFn.firstCall.args[0][0].action).to.equal("fail");
    });

    it("should write no answer when the count can't be taken back", async () => {
      for (const statusCode of [412, 503]) {
        replace(deps, "compare", fake.resolves(true));
        const refused = Object.assign(new Error("Refused."), { statusCode });
        const logEventsFn = fake.resolves();

        let thrown;
        try {
          await main({
            payload,
            context,
            aggregateFn: fake.returns(live()),
            commandFn: fake.rejects(refused),
            logEventsFn,
          });
        } catch (error) {
          thrown = error;
        }

        expect(thrown).to.equal(refused);
        expect(logEventsFn).to.not.have.been.called;
        restore();
      }
    });

    it("should have it taken back once when the answer's number is taken and the answer is written again", async () => {
      replace(deps, "compare", fake.resolves(true));
      let answers = 0;
      const logEventsFn = fake(async ([{ action }]) => {
        if (action == "answer" && !answers++)
          throw Object.assign(new Error("Taken."), { statusCode: 412 });
      });
      const commandFn = fake.resolves({ statusCode: 204 });

      await main({
        payload,
        context,
        aggregateFn: fake.returns(live()),
        commandFn,
        logEventsFn,
      });

      expect(commandFn).to.have.been.calledOnceWith(release);
      expect(logEventsFn.args.map(([[{ action }]]) => action)).to.deep.equal([
        "answer",
        "answer",
      ]);
    });

    it("should take nothing back for an answer picked up, for a challenge that was not counted, or in a notice's run", async () => {
      replace(deps, "compare", fake.resolves(true));
      for (const state of [
        { answered: "some-date", answerNumber: 1 },
        { factorFlow: undefined },
      ]) {
        const commandFn = fake();
        await main({
          payload,
          context,
          aggregateFn: fake.returns(live(state)),
          commandFn,
          logEventsFn: fake.resolves(),
          generateRootFn: fake.returns("some-attempt-id"),
        });
        expect(commandFn).to.not.have.been.called;
      }

      const logEventsFn = fake.resolves();
      await main({
        operation: {
          id: "some-answer-hash",
          source: { headers: { root: contextChallenge }, payload: {} },
        },
        context,
        commandFn: fake(),
        logEventsFn,
      });
      expect(logEventsFn).to.not.have.been.called;
    });
  });

  describe("a second proof read when a sign-in's mailed code is accepted", () => {
    const factorAccount = { root: "some-account-root", service: "core", network };
    const mailed = (state) => ({
      lastEventNumber: 0,
      state: {
        ...challenge,
        method: "email",
        factorAccount,
        upgrade: { account: factorAccount },
        expires: deps.moment().add(1, "m").toDate().toISOString(),
        ...state,
      },
    });
    // What the answer keeps as `required`, for an account with `twoFactor`.
    const kept = async (twoFactor, state) => {
      replace(deps, "compare", fake.returns(true));
      const logEventsFn = fake.resolves();
      const aggregateFn = fake(async (root, { domain } = {}) =>
        domain == "account" ? { state: { twoFactor } } : mailed(state)
      );
      await main({ payload, context, aggregateFn, commandFn: fake(), logEventsFn });
      restore();
      return { required: logEventsFn.firstCall.args[0][0].payload.required, aggregateFn };
    };

    it("should ask for a code of the app or for the password, as the account has it now, and for nothing when it has none", async () => {
      expect((await kept({ method: "app", enabled: true })).required).to.deep.equal({ method: "app" });
      expect((await kept({ method: "email", enabled: true })).required).to.deep.equal({ method: "password" });
      expect((await kept({ enabled: false })).required).to.equal(undefined);
      const never = await kept();
      expect(never.required).to.equal(undefined);
      expect(never.aggregateFn).to.have.been.calledWith("some-account-root", { domain: "account" });
    });

    it("should read no account for a challenge issued with a second proof, one that names no account, or one that is itself a second proof", async () => {
      const on = { method: "email", enabled: true };
      const issued = await kept(on, { required: { method: "app" } });
      expect(issued.required).to.deep.equal({ method: "app" });
      const unnamed = await kept(on, { factorAccount: undefined });
      expect(unnamed.required).to.equal(undefined);
      for (const { aggregateFn } of [issued, unnamed])
        expect(aggregateFn).to.not.have.been.calledWith("some-account-root");
    });
  });

  describe("an authenticator app's code", () => {
    const factorAccount = { root: "some-account-root", service: "core", network };
    const proof = {
      action: "record-totp-step",
      payload: { totpStep: 7, authenticatorId: "some-authenticator-id" },
    };
    // The use as the answer keeps it: with the challenge it answered.
    const factor = {
      domain: "account",
      service: "core",
      root: "some-account-root",
      correctNumber: 4,
      action: proof.action,
      payload: {
        totpStep: 7,
        authenticatorId: "some-authenticator-id",
        factorChallenge: contextChallenge,
      },
    };
    const appOn = { method: "app", enabled: true };
    const taken = () => Object.assign(new Error("Taken."), { statusCode: 412 });
    // A run for the stored answer, over an account that holds `state`.
    const finish = ({ use = factor, state, logEventsFn, commandFn = fake() }) =>
      main({
        operation: {
          id: "some-answer-hash",
          source: {
            headers: { root: contextChallenge },
            payload: { factor: use, upgrade: { account: factorAccount } },
          },
        },
        context,
        aggregateFn: fake.resolves({
          lastEventNumber: 6,
          state: { authenticatorId: "some-authenticator-id", ...state },
        }),
        commandFn,
        logEventsFn,
      });
    const live = (state) => ({
      lastEventNumber: 0,
      state: {
        method: "app",
        factorAccount,
        claims: challenge.claims,
        expires: deps.moment().add(1, "m").toDate().toISOString(),
        ...state,
      },
    });
    const thrownBy = async (args) => {
      try {
        await main({ context, payload, ...args });
      } catch (e) {
        return e;
      }
    };
    const refusal = (reason) =>
      Object.assign(new Error("Refused."), { statusCode: 409, publicInfo: { reason } });

    it("should have the code checked against the challenge's account, and keep the event of its use and a hash of it in the answer, never the code", async () => {
      replace(deps, "hash", fake.resolves("some-hash-of-the-code"));
      const commandFn = fake.resolves({ body: { number: 4, proof } });
      const logEventsFn = fake.resolves();

      await main({
        payload,
        context,
        aggregateFn: fake.returns(live({ upgrade: challengeUpgrade })),
        commandFn,
        logEventsFn,
      });

      expect(commandFn).to.have.been.calledOnceWith({
        domain: "account",
        name: "verify-authenticator",
        payload: { code },
        options: { account: "some-account-root" },
      });
      expect(deps.hash).to.have.been.calledOnceWith(code);
      const [[answer]] = logEventsFn.firstCall.args;
      expect(answer.payload).to.deep.equal({
        answered: deps.stringDate(),
        answerNumber: 1,
        factor,
        proof: "some-hash-of-the-code",
        upgrade: challengeUpgrade,
        claims: challenge.claims,
      });
      expect(JSON.stringify(answer)).to.not.include(code);
    });

    it("should number an event carried for the same account after the code's use when both are numbered from the same account, and leave any other as it is", async () => {
      replace(deps, "hash", fake.resolves("some-hash-of-the-code"));
      const logEventsFn = fake.resolves();
      const events = [
        { domain: "account", service: "core", root: "some-account-root", action: "set-password", correctNumber: 4 },
        { domain: "account", service: "core", root: "some-account-root", action: "set-email", correctNumber: 3 },
        { domain: "account", service: "core", root: "some-claim-root", action: "claim-email", correctNumber: 4 },
        { domain: "principal", service: "core", root: "some-account-root", action: "remove-roles", correctNumber: 4 },
      ];

      await main({
        payload,
        context,
        aggregateFn: fake.returns(live({ events })),
        commandFn: fake.resolves({ body: { number: 4, proof } }),
        logEventsFn,
      });

      expect(logEventsFn.firstCall.args[0][0].payload.events).to.deep.equal([
        { ...events[0], correctNumber: 5 },
        events[1],
        events[2],
        events[3],
      ]);
    });

    it("should count a code that is refused as wrong, a password and no answer as wrong answers", async () => {
      for (const [sent, commandFn] of [
        [payload, fake.rejects(refusal("wrong"))],
        [{ password: "some-password" }, fake()],
        [{}, fake()],
      ]) {
        const logEventsFn = fake.resolves();
        const error = await thrownBy({
          payload: sent,
          aggregateFn: fake.returns(live()),
          commandFn,
          logEventsFn,
          generateRootFn: fake.returns("some-attempt-id"),
        });
        expect(error.statusCode).to.equal(409);
        expect(error.message).to.equal("This code is wrong.");
        expect(logEventsFn.firstCall.args[0][0].action).to.equal("fail");
      }
    });

    it("should pass on any other failure of the check, and count nothing", async () => {
      const failure = refusal("requests");
      const logEventsFn = fake.resolves();
      const error = await thrownBy({
        aggregateFn: fake.returns(live()),
        commandFn: fake.rejects(failure),
        logEventsFn,
      });
      expect(error).to.equal(failure);
      expect(logEventsFn).to.not.have.been.called;
    });

    it("should compare a code sent again for an answered challenge with the hash kept on the answer, and check it nowhere else", async () => {
      const compare = fake(async (sent, hash) => sent == code && hash == "some-hash-of-the-code");
      replace(deps, "compare", compare);
      const commandFn = fake();
      const answered = live({ answered: "some-time", answerNumber: 1, proof: "some-hash-of-the-code" });

      const result = await main({
        payload,
        context,
        aggregateFn: fake.returns(answered),
        commandFn,
        logEventsFn: fake.resolves(),
        generateRootFn: fake.returns("some-attempt-id"),
      });
      const error = await thrownBy({
        payload: { code: "some-other-code" },
        aggregateFn: fake.returns(answered),
        commandFn,
        logEventsFn: fake.resolves(),
        generateRootFn: fake.returns("some-attempt-id"),
      });

      expect(result.afterCommit.event).to.deep.equal({ root: contextChallenge, number: 1 });
      expect(error.message).to.equal("This code is wrong.");
      expect(commandFn).to.not.have.been.called;
    });

    it("should write the code's use to the account as the first step, before what the challenge carried and the session's upgrade", async () => {
      const order = [];
      const logEventsFn = fake(async (events, { step }) => order.push(step));
      const commandFn = fake(async ({ step }) => order.push(step));
      const carried = [{ domain: "principal", service, action: "add-roles" }];

      const result = await main({
        operation: {
          id: "some-answer-hash",
          source: {
            headers: { root: contextChallenge },
            payload: { factor, events: carried, upgrade: { account: factorAccount } },
          },
        },
        context,
        commandFn,
        logEventsFn,
      });

      expect(order).to.deep.equal(["factor:4", `carried:${service}.principal`, "session-upgrade"]);
      expect(logEventsFn.firstCall.args).to.deep.equal([[factor], { step: "factor:4" }]);
      expect(result.events[0].payload.outcome).to.equal("completed");
    });

    it("should end an answer whose code's number is taken, and whose code the account has used since, as factor-replayed, with nothing else written, and refuse it with 409", async () => {
      const recovery = {
        ...factor,
        action: "use-recovery-code",
        payload: {
          recoveryCode: "some-salt:some-digest",
          authenticatorId: "some-authenticator-id",
          factorChallenge: contextChallenge,
        },
      };
      for (const [use, state] of [
        // The step of the code, or a later one, was accepted elsewhere.
        [factor, { twoFactor: appOn, totpStep: 7, factorChallenge: "some-other-challenge" }],
        [factor, { twoFactor: appOn, totpStep: 8 }],
        // The recovery code is no longer one the account keeps.
        [recovery, { twoFactor: appOn, totpStep: 1, recoveryCodes: ["some-other-salt:some-other-digest"] }],
        // The app was turned off.
        [factor, { twoFactor: { enabled: false }, authenticatorId: undefined }],
        // Another app was set up since: the code was never checked against
        // it, whatever its step and whatever that app keeps.
        [factor, { twoFactor: appOn, totpStep: 6, authenticatorId: "some-other-authenticator-id" }],
        [
          recovery,
          {
            twoFactor: appOn,
            totpStep: 1,
            recoveryCodes: ["some-salt:some-digest"],
            authenticatorId: "some-other-authenticator-id",
          },
        ],
      ]) {
        const logEventsFn = fake.rejects(taken());
        const commandFn = fake();

        const result = await finish({ use, state, logEventsFn, commandFn });

        expect(result).to.deep.equal({
          events: [
            {
              action: "complete",
              root: contextChallenge,
              payload: { source: "some-answer-hash", outcome: "factor-replayed" },
            },
          ],
        });
        expect(logEventsFn).to.have.been.calledOnce;
        expect(commandFn).to.not.have.been.called;
      }

      replace(deps, "hash", fake.resolves("some-hash-of-the-code"));
      const { thenFn } = await main({
        payload,
        context,
        aggregateFn: fake.returns(live()),
        commandFn: fake.resolves({ body: { number: 4, proof } }),
        logEventsFn: fake.resolves(),
      });
      let error;
      try {
        await thenFn({ completion: { payload: { outcome: "factor-replayed" } } });
      } catch (e) {
        error = e;
      }
      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({ reason: "factor-replayed" });
    });

    it("should write the use of a code that can still be used at the account's next number when its own was taken by something else, as often as that happens, and sign in", async () => {
      const recovery = {
        ...factor,
        action: "use-recovery-code",
        payload: {
          recoveryCode: "some-salt:some-digest",
          authenticatorId: "some-authenticator-id",
          factorChallenge: contextChallenge,
        },
      };
      for (const [use, state] of [
        [factor, { twoFactor: appOn, totpStep: 6 }],
        [recovery, { twoFactor: appOn, totpStep: 9, recoveryCodes: ["some-salt:some-digest"] }],
      ]) {
        // Two numbers are lost before one is written.
        let lost = 2;
        const logEventsFn = fake(async () => {
          if (lost-- > 0) throw taken();
        });

        const result = await finish({ use, state, logEventsFn });

        expect(logEventsFn.args).to.deep.equal([
          [[use], { step: "factor:4" }],
          [[{ ...use, correctNumber: 7 }], { step: "factor:7" }],
          [[{ ...use, correctNumber: 7 }], { step: "factor:7" }],
        ]);
        expect(result.events[0].payload.outcome).to.equal("completed");
      }
    });

    it("should carry on when the account names this challenge as the last to use a code: the other run of this answer wrote the use", async () => {
      const logEventsFn = fake(async (events, { step }) => {
        if (step.startsWith("factor")) throw taken();
      });

      const result = await finish({
        state: { twoFactor: appOn, totpStep: 7, factorChallenge: contextChallenge },
        logEventsFn,
      });

      expect(logEventsFn).to.have.been.calledOnce;
      expect(result.events[0].payload.outcome).to.equal("completed");
    });

    it("should pass on any other failure to write the code's use, to be tried again", async () => {
      const failure = Object.assign(new Error("Down."), { statusCode: 500 });
      let error;
      try {
        await main({
          operation: {
            id: "some-answer-hash",
            source: { headers: { root: contextChallenge }, payload: { factor } },
          },
          context,
          commandFn: fake(),
          logEventsFn: fake.rejects(failure),
        });
      } catch (e) {
        error = e;
      }
      expect(error).to.equal(failure);
    });

    it("should say a challenge of this kind expired or was tried too often in its own words", async () => {
      const expired = await thrownBy({
        aggregateFn: fake.returns(live({ expires: deps.moment().subtract(1, "m").toDate().toISOString() })),
      });
      const tried = await thrownBy({ aggregateFn: fake.returns(live({ attempts: 5 })) });
      expect(expired.message).to.equal("This sign-in expired. Start it again.");
      expect(tried.message).to.equal("Too many codes have been tried. Start the sign-in again.");
    });
  });
});
