import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, stub } from "sinon";

import commandPost from "@blossm/command-post";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const payload = {
  principal: {
    root: "some-principal-root",
    service: "some-principal-service",
    network: "some-principal-network",
  },
};

const root = "some-root";
const context = {
  some: "context",
  session: {
    root,
    service: "some-context-session-service",
    network: "some-context-session-network",
  },
};

process.env.DOMAIN = "session";
process.env.SERVICE = "some-service";
process.env.NETWORK = "some-network";

const stale = () =>
  Object.assign(new Error("Event number incorrect."), { statusCode: 412 });

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should write the upgrade at the session's next number and answer the new context, with no token", async () => {
    const aggregateFake = fake.returns({ lastEventNumber: 4, state: {} });
    const logEventsFnFake = fake.resolves();

    const result = await main({
      payload,
      context,
      aggregateFn: aggregateFake,
      logEventsFn: logEventsFnFake,
    });

    expect(aggregateFake).to.have.been.calledOnceWith(root);
    expect(logEventsFnFake).to.have.been.calledOnceWith([
      { root, action: "upgrade", correctNumber: 5, payload },
    ]);
    // The context, and nothing to sign with or to hand out.
    expect(result).to.deep.equal({
      response: { context: { ...context, ...payload } },
      statusCode: 202,
    });
    expect(Object.keys(deps)).to.deep.equal([
      "isDeepStrictEqual",
      "badRequestError",
      "conflictError",
    ]);
  });
  it("should return empty if payload is empty", async () => {
    const aggregateFake = fake();

    const result = await main({
      payload: {},
      context,
      aggregateFn: aggregateFake,
    });

    expect(result).to.be.undefined;
    expect(aggregateFake).to.not.have.been.called;
  });
  it("should throw correctly if session terminated", async () => {
    const logEventsFnFake = fake();

    const error = await thrownBy(() =>
      main({
        payload,
        context,
        aggregateFn: fake.returns({ state: { terminated: "some-date" } }),
        logEventsFn: logEventsFnFake,
      })
    );

    expect(error.statusCode).to.equal(400);
    expect(error.message).to.equal("This session is terminated.");
    expect(error.toJSON().info).to.deep.equal({ reason: "session-terminated" });
    expect(logEventsFnFake).to.not.have.been.called;
  });
  it("should write nothing when the session already holds what is asked for, even once terminated", async () => {
    for (const state of [payload, { ...payload, terminated: "some-date" }]) {
      const logEventsFnFake = fake();

      const result = await main({
        payload,
        context,
        aggregateFn: fake.returns({ lastEventNumber: 4, state }),
        logEventsFn: logEventsFnFake,
      });

      expect(logEventsFnFake).to.not.have.been.called;
      expect(result).to.deep.equal({
        response: { context: { ...context, ...payload } },
        statusCode: 202,
      });
    }
  });
  it("should write when the session holds another reference under the same name", async () => {
    const logEventsFnFake = fake.resolves();

    await main({
      payload,
      context,
      aggregateFn: fake.returns({
        lastEventNumber: 4,
        state: { principal: { ...payload.principal, root: "some-other-root" } },
      }),
      logEventsFn: logEventsFnFake,
    });

    expect(logEventsFnFake).to.have.been.calledOnce;
  });
  const account = { root: "some-account-root", service: "core", network: "some.network" };
  const another = { ...account, root: "some-other-account-root" };
  it("should refuse another account to a session that has one, also once it is terminated, and write nothing", async () => {
    for (const state of [
      { account: another },
      { account: another, terminated: "some-date" },
      // The same root on another network is another account.
      { account: { ...account, network: "some.other-network" } },
    ]) {
      const logEventsFnFake = fake();

      const error = await thrownBy(() =>
        main({
          payload: { ...payload, account },
          context,
          aggregateFn: fake.returns({ lastEventNumber: 4, state }),
          logEventsFn: logEventsFnFake,
        })
      );

      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({
        reason: "session-has-account",
      });
      expect(logEventsFnFake).to.not.have.been.called;
    }
  });
  it("should decide from the stored session and not from the context it is sent", async () => {
    const error = await thrownBy(() =>
      main({
        payload: { account },
        // As a token from before the session had an account, or one that
        // names the account asked for.
        context: { ...context, account },
        aggregateFn: fake.returns({
          lastEventNumber: 4,
          state: { account: another },
        }),
        logEventsFn: fake(),
      })
    );

    expect(error.toJSON().info.reason).to.equal("session-has-account");
  });
  it("should give the same account again what it lacks, and a session with no account its first", async () => {
    for (const state of [{ account }, {}, { principal: payload.principal }]) {
      const logEventsFnFake = fake.resolves();

      const result = await main({
        payload: { ...payload, account },
        context,
        aggregateFn: fake.returns({ lastEventNumber: 4, state }),
        logEventsFn: logEventsFnFake,
      });

      expect(logEventsFnFake).to.have.been.calledOnce;
      expect(result.statusCode).to.equal(202);
    }
  });
  it("should leave a principal sent with no account to a session that has an account", async () => {
    const logEventsFnFake = fake.resolves();

    const result = await main({
      payload,
      context,
      aggregateFn: fake.returns({ lastEventNumber: 4, state: { account } }),
      logEventsFn: logEventsFnFake,
    });

    expect(logEventsFnFake).to.have.been.calledOnce;
    expect(result.statusCode).to.equal(202);
  });
  it("should refuse overwriting an existing principal on a session that already has an account", async () => {
    const logEventsFnFake = fake();
    const otherPrincipal = { ...payload.principal, root: "some-other-principal" };

    const error = await thrownBy(() =>
      main({
        payload,
        context,
        aggregateFn: fake.returns({
          lastEventNumber: 4,
          state: { account, principal: otherPrincipal },
        }),
        logEventsFn: logEventsFnFake,
      })
    );

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({
      reason: "session-has-account",
    });
    expect(logEventsFnFake).to.not.have.been.called;
  });
  it("should refuse an account that another writer gave the session while its number was taken", async () => {
    const logEventsFnFake = fake.rejects(stale());
    let sessionReads = 0;

    const error = await thrownBy(() =>
      main({
        payload: { account },
        context,
        aggregateFn: fake((readRoot, opts) => {
          if (opts?.domain === "account")
            return { state: { credentialVersion: 2 } };
          sessionReads++;
          return sessionReads === 1
            ? { lastEventNumber: 4, state: {} }
            : { lastEventNumber: 5, state: { account: another } };
        }),
        logEventsFn: logEventsFnFake,
      })
    );

    expect(error.toJSON().info.reason).to.equal("session-has-account");
    expect(logEventsFnFake).to.have.been.calledOnce;
    expect(logEventsFnFake.firstCall.args[0][0].payload).to.deep.equal({
      account,
      credentialVersion: 2,
    });
  });
  it("should answer without a second write when the writer that took its number wrote the same", async () => {
    const logEventsFnFake = fake.rejects(stale());

    const result = await main({
      payload,
      context,
      aggregateFn: stub()
        .onFirstCall()
        .returns({ lastEventNumber: 4, state: {} })
        .onSecondCall()
        .returns({ lastEventNumber: 5, state: payload }),
      logEventsFn: logEventsFnFake,
    });

    expect(logEventsFnFake).to.have.been.calledOnce;
    expect(result.statusCode).to.equal(202);
  });
  it("should read the session again when its number was taken", async () => {
    const aggregateFake = stub()
      .onFirstCall()
      .returns({ lastEventNumber: 4, state: {} })
      .onSecondCall()
      .returns({ lastEventNumber: 5, state: {} });
    const logEventsFnFake = stub()
      .onFirstCall()
      .rejects(stale())
      .onSecondCall()
      .resolves();

    const result = await main({
      payload,
      context,
      aggregateFn: aggregateFake,
      logEventsFn: logEventsFnFake,
    });

    expect(logEventsFnFake.secondCall.args[0][0].correctNumber).to.equal(6);
    expect(result.response.context).to.deep.equal({ ...context, ...payload });
  });
  it("should refuse a session that was terminated while its number was taken", async () => {
    const error = await thrownBy(() =>
      main({
        payload,
        context,
        aggregateFn: stub()
          .onFirstCall()
          .returns({ lastEventNumber: 4, state: {} })
          .onSecondCall()
          .returns({ lastEventNumber: 5, state: { terminated: "some-date" } }),
        logEventsFn: fake.rejects(stale()),
      })
    );

    expect(error.statusCode).to.equal(400);
  });
  it("should pass on a third refused number, and any other failure at once", async () => {
    const always = fake.rejects(stale());
    const aggregateFake = fake.returns({ lastEventNumber: 4, state: {} });
    const refused = await thrownBy(() =>
      main({ payload, context, aggregateFn: aggregateFake, logEventsFn: always })
    );
    expect(refused.statusCode).to.equal(412);
    expect(always).to.have.been.calledThrice;

    const failure = new Error("the store was not reached");
    const once = fake.rejects(failure);
    expect(
      await thrownBy(() =>
        main({ payload, context, aggregateFn: aggregateFake, logEventsFn: once })
      )
    ).to.equal(failure);
    expect(once).to.have.been.calledOnce;
  });

  // The command as the runtime runs it, over a store that numbers the
  // session's events and drops one whose idempotency key it already holds.
  describe("run by the runtime", () => {
    const runtime = () => {
      const written = [{ payload: {} }];
      const none = () => () => undefined;
      const handler = commandPost({
        mainFn: main,
        aggregateFn: () => async () => ({
          lastEventNumber: written.length - 1,
          state: Object.assign({}, ...written.map((e) => e.payload)),
        }),
        commandFn: none,
        queryAggregatesFn: none,
        readFactFn: none,
        streamFactFn: none,
        countFn: none,
        addFn: async ({ eventData }) => {
          // As the store does: look for the key, then check the number.
          const known = eventData.map(({ event }) =>
            written.some(
              (e) => e.headers?.idempotency == event.headers.idempotency
            )
          );
          await Promise.resolve();
          for (const [index, { event, number }] of eventData.entries()) {
            if (known[index]) continue;
            if (number != written.length) throw stale();
            written.push(event);
          }
          return {
            body: {
              outcomes: known.map((is) => (is ? "duplicate" : "committed")),
            },
          };
        },
      });
      const send = async (idempotency) => {
        const reply = {};
        const res = {
          set: () => res,
          status: (status) => ((reply.status = status), res),
          send: (body) => (reply.body = body),
        };
        await handler(
          { body: { payload, context, headers: { idempotency } } },
          res
        );
        return reply;
      };
      return { send, written };
    };

    it("writes one upgrade when a step is sent twice at the same moment, and answers both", async () => {
      const { send, written } = runtime();

      const replies = await Promise.all([send("some-step"), send("some-step")]);

      // The session's start and one upgrade.
      expect(written).to.have.lengthOf(2);
      expect(written[1].headers.action).to.equal("upgrade");
      expect(written[1].payload).to.deep.equal(payload);
      for (const reply of replies) {
        expect(reply.status).to.equal(202);
        expect(reply.body.context).to.deep.equal({ ...context, ...payload });
        expect(reply.body._tokens).to.be.undefined;
      }
    });
    it("writes nothing more when the same step is sent again later", async () => {
      const { send, written } = runtime();

      await send("some-step");
      const again = await send("some-step");

      expect(written).to.have.lengthOf(2);
      expect(again.status).to.equal(202);
    });
    it("writes one upgrade when two different steps ask for the same at the same moment", async () => {
      const { send, written } = runtime();

      const replies = await Promise.all([send("some-step"), send("another")]);

      expect(written).to.have.lengthOf(2);
      expect(replies.map((reply) => reply.status)).to.deep.equal([202, 202]);
    });
  });
});
