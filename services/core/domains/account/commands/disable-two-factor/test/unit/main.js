import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const accountRoot = "some-account-root";
const context = { account: { root: accountRoot, service, network } };
const payload = { password: "some-password" };
// A username account that asks for a second proof, as the store holds it.
const account = {
  root: accountRoot,
  lastEventNumber: 4,
  state: {
    username: "some-username",
    password: "some-hash",
    outcome: "registered",
    twoFactor: { method: "email", enabled: true },
  },
};
const minutesAgo = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();
// The stores: the account, and the count of tries when `count` gives one.
const stores = ({ held = account, count } = {}) =>
  fake(async (root) => (root == accountRoot ? held : count));
const stale = () => Object.assign(new Error("Taken."), { statusCode: 412 });

process.env.SERVICE = service;
process.env.NETWORK = network;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (args) => {
  try {
    await main({
      payload,
      context,
      aggregateFn: stores(),
      logEventsFn: fake.resolves(),
      generateRootFn: fake.returns("some-request-id"),
      ...args,
    });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  let clock;
  let compare;
  // What a comparison finds, which a test may set.
  let matches;
  beforeEach(() => {
    clock = useFakeTimers({ now, toFake: ["Date"] });
    matches = async (sent, hash) => sent == "some-password" && hash == "some-hash";
    compare = fake((...args) => matches(...args));
    replace(deps, "compare", compare);
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("counts the try, compares the password, and turns the second proof off on the account's next number", async () => {
    const order = [];
    matches = async () => order.push("compare");
    const logEventsFn = fake(async () => order.push("count"));

    const result = await main({
      payload,
      context,
      aggregateFn: stores(),
      logEventsFn,
      generateRootFn: fake.returns("some-request-id"),
    });

    expect(order).to.deep.equal(["count", "compare"]);
    const [[counted]] = logEventsFn.firstCall.args;
    expect(counted).to.deep.include({ action: "request", correctNumber: 0 });
    expect(counted.root).to.not.equal(accountRoot);
    expect(counted.payload).to.deep.equal({
      requested: new Date(now).toISOString(),
      requestId: "some-request-id",
    });
    expect(result).to.deep.equal({
      events: [
        {
          action: "disable-two-factor",
          root: accountRoot,
          correctNumber: 5,
          payload: { twoFactor: { enabled: false } },
        },
      ],
      response: {
        receipt: { account: { root: accountRoot, service, network } },
      },
    });
    // The password is in nothing written or answered.
    expect(JSON.stringify([result, logEventsFn.args])).to.not.include(
      "some-password"
    );
  });

  it("answers an account whose second proof is off with nothing, and counts and compares nothing", async () => {
    for (const twoFactor of [undefined, { enabled: false }]) {
      const logEventsFn = fake();

      const result = await main({
        payload,
        context,
        aggregateFn: stores({
          held: { ...account, state: { ...account.state, twoFactor } },
        }),
        logEventsFn,
      });

      expect(result).to.equal(undefined);
      expect(logEventsFn).to.not.have.been.called;
      expect(compare).to.not.have.been.called;
    }
  });

  it("refuses a wrong password, and one over 72 bytes that bcrypt would take for the right one, with 400 and never repeats it", async () => {
    const wrong = await thrownBy({ payload: { password: "some-wrong-password" } });
    expect(wrong.statusCode).to.equal(400);
    expect(wrong.toJSON().info).to.deep.equal({ reason: "password" });
    expect(JSON.stringify(wrong)).to.not.include("some-wrong-password");

    matches = async () => true;
    const tooLong = await thrownBy({ payload: { password: "a".repeat(73) } });
    expect(compare).to.have.been.calledTwice;
    expect(tooLong.toJSON().info).to.deep.equal({ reason: "password" });
  });

  it("lets five passwords be tried for an account in fifteen minutes, and compares nothing for a sixth", async () => {
    const full = {
      lastEventNumber: 5,
      state: { requests: [16, 14, 10, 5, 1, 0].map(minutesAgo) },
    };
    const logEventsFn = fake();

    const error = await thrownBy({
      aggregateFn: stores({ count: full }),
      logEventsFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
    expect(logEventsFn).to.not.have.been.called;
    expect(compare).to.not.have.been.called;

    // The oldest has left the window: the fifth is counted, on the next number.
    const room = {
      lastEventNumber: 4,
      state: { requests: [16, 14, 10, 5, 1].map(minutesAgo) },
    };
    const counted = fake.resolves();
    expect(
      await thrownBy({ aggregateFn: stores({ count: room }), logEventsFn: counted })
    ).to.equal(undefined);
    expect(counted.firstCall.args[0][0].correctNumber).to.equal(5);
  });

  it("counts a try again when another took its number, until it is written or the limit is reached", async () => {
    let tries = 0;
    const logEventsFn = fake(async () => {
      if (++tries < 3) throw stale();
    });
    expect(await thrownBy({ logEventsFn })).to.equal(undefined);
    expect(logEventsFn).to.have.been.calledThrice;

    // Each lost number is one more counted: the limit ends the tries.
    let counted = 3;
    const aggregateFn = fake(async (root) =>
      root == accountRoot
        ? account
        : {
            lastEventNumber: counted - 1,
            state: { requests: Array(counted++).fill(minutesAgo(1)) },
          }
    );
    const never = fake.rejects(stale());
    const error = await thrownBy({ aggregateFn, logEventsFn: never });
    expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
    expect(never).to.have.been.calledTwice;
    expect(compare).to.have.been.calledOnce;
  });

  it("compares nothing when the try can't be counted", async () => {
    const down = Object.assign(new Error("Down."), { statusCode: 503 });

    expect(await thrownBy({ logEventsFn: fake.rejects(down) })).to.equal(down);
    expect(compare).to.not.have.been.called;
  });

  describe("for an authenticator app", () => {
    const app = {
      ...account,
      state: { ...account.state, twoFactor: { method: "app", enabled: true } },
    };

    it("has the try counted and the code checked by the command that owns the codes, compares no password, and turns the second proof off on the account's next number", async () => {
      const commandFn = fake.resolves({ body: { number: 5, proof: {} } });
      const logEventsFn = fake();

      const result = await main({
        payload: { code: "123456", password: "some-password" },
        context,
        aggregateFn: stores({ held: app }),
        commandFn,
        logEventsFn,
      });

      expect(commandFn).to.have.been.calledOnceWith({
        domain: "account",
        name: "verify-authenticator",
        payload: { code: "123456" },
        options: { account: accountRoot, counted: true },
      });
      expect(compare).to.not.have.been.called;
      expect(logEventsFn).to.not.have.been.called;
      expect(result.events).to.deep.equal([
        {
          action: "disable-two-factor",
          root: accountRoot,
          correctNumber: 5,
          payload: { twoFactor: { enabled: false } },
        },
      ]);
    });

    it("refuses the password alone as a wrong code, with nothing checked", async () => {
      const commandFn = fake();

      const error = await thrownBy({ aggregateFn: stores({ held: app }), commandFn });

      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({ reason: "wrong" });
      expect(commandFn).to.not.have.been.called;
      expect(compare).to.not.have.been.called;
    });

    it("passes on what a wrong code is refused with, and writes nothing", async () => {
      const refusal = Object.assign(new Error("This code is wrong."), { statusCode: 409 });

      const error = await thrownBy({
        payload: { code: "000000" },
        aggregateFn: stores({ held: app }),
        commandFn: fake.rejects(refusal),
      });

      expect(error).to.equal(refusal);
    });
  });

  it("refuses no password as a wrong one for a second proof that is a mailed code", async () => {
    const error = await thrownBy({ payload: { code: "123456" } });
    expect(error.statusCode).to.equal(400);
    expect(error.toJSON().info).to.deep.equal({ reason: "password" });
    expect(compare).to.not.have.been.called;
  });
});
