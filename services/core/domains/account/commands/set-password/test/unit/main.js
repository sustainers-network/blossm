import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const accountRoot = "some-account-root";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const payload = {
  currentPassword: "some-old-password",
  password: "some-new-password",
};
const context = { account: { root: accountRoot, service, network } };
// A username account whose setup finished, as the store holds it.
const registered = {
  root: accountRoot,
  lastEventNumber: 1,
  state: {
    username: "some-username",
    password: "some-old-hash",
    outcome: "registered",
  },
};
const minutesAgo = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();
const stores = ({ held = registered, count } = {}) =>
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
  let hashFake;
  let compareFake;
  beforeEach(() => {
    clock = useFakeTimers({ now, toFake: ["Date"] });
    hashFake = fake.resolves("some-new-hash");
    compareFake = fake.resolves(true);
    replace(deps, "hash", hashFake);
    replace(deps, "compare", compareFake);
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("replaces the password of a username account after checking the current password, on the account's next number", async () => {
    const aggregateFn = stores();
    const logEventsFn = fake.resolves();

    const result = await main({
      payload,
      context,
      aggregateFn,
      logEventsFn,
      generateRootFn: fake.returns("some-request-id"),
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "set-password",
          root: accountRoot,
          correctNumber: 2,
          payload: { password: "some-new-hash" },
        },
      ],
      response: {
        receipt: { account: { root: accountRoot, service, network } },
      },
    });
    expect(aggregateFn).to.have.been.calledWith(accountRoot);
    expect(logEventsFn).to.have.been.calledOnce;
    expect(compareFake).to.have.been.calledOnceWith(
      "some-old-password",
      "some-old-hash"
    );
    expect(hashFake).to.have.been.calledOnceWith("some-new-password");
    // Only the hash is written or answered.
    expect(JSON.stringify(result)).to.not.include("some-new-password");
    expect(JSON.stringify(result)).to.not.include("some-old-password");
  });

  it("refuses a wrong or over-72-byte current password, and hashes nothing", async () => {
    restore();
    replace(deps, "hash", hashFake);
    replace(deps, "compare", fake.resolves(false));
    const wrong = await thrownBy();
    expect(wrong.statusCode).to.equal(400);
    expect(wrong.toJSON().info).to.deep.equal({ reason: "password" });

    restore();
    replace(deps, "hash", hashFake);
    replace(deps, "compare", fake.resolves(true));
    const tooLong = await thrownBy({
      payload: { ...payload, currentPassword: "a".repeat(73) },
    });
    expect(tooLong.statusCode).to.equal(400);
    expect(tooLong.toJSON().info).to.deep.equal({ reason: "password" });
    expect(hashFake).to.not.have.been.called;
  });

  it("refuses the sixth try in fifteen minutes before comparing or hashing", async () => {
    const logEventsFn = fake.resolves();
    const count = {
      lastEventNumber: 7,
      state: { requests: [1, 2, 3, 4, 5].map(minutesAgo) },
    };

    const error = await thrownBy({
      aggregateFn: stores({ count }),
      logEventsFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
    expect(logEventsFn).to.not.have.been.called;
    expect(compareFake).to.not.have.been.called;
    expect(hashFake).to.not.have.been.called;

    // A try older than the window is not counted.
    count.state.requests[0] = minutesAgo(16);
    expect(await thrownBy({ aggregateFn: stores({ count }) })).to.equal(
      undefined
    );
  });

  it("retries counting the attempt when the count number is taken", async () => {
    let taken = 2;
    const logEventsFn = fake(async () => {
      if (taken-- > 0) throw stale();
    });

    expect(await thrownBy({ logEventsFn })).to.equal(undefined);
    expect(logEventsFn).to.have.callCount(3);
  });

  it("refuses an account that has no username, and hashes nothing", async () => {
    const error = await thrownBy({
      aggregateFn: stores({
        held: {
          lastEventNumber: 0,
          state: {
            emailHmac: "some-hmac",
            emailEncrypted: "some-encrypted-email",
            account: {},
            principal: {},
          },
        },
      }),
    });

    expect(error.statusCode).to.equal(400);
    expect(error.toJSON().info).to.deep.equal({ reason: "no-username" });
    expect(compareFake).to.not.have.been.called;
    expect(hashFake).to.not.have.been.called;
  });

  it("refuses an account whose setup has not finished, and hashes nothing", async () => {
    const error = await thrownBy({
      aggregateFn: stores({
        held: {
          lastEventNumber: 0,
          state: { username: "some-username", password: "some-old-hash" },
        },
      }),
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "registering" });
    expect(compareFake).to.not.have.been.called;
    expect(hashFake).to.not.have.been.called;
  });

  it("refuses a password under 10 characters or over 72 bytes, and never repeats it", async () => {
    for (const password of [
      "",
      "123456789",
      // Nine characters, however many bytes.
      "é".repeat(9),
      "a".repeat(73),
      "é".repeat(37),
    ]) {
      const error = await thrownBy({ payload: { ...payload, password } });
      expect(error && error.statusCode, password).to.equal(400);
      expect(error.toJSON().info).to.deep.equal({ reason: "password_length" });
      if (password) expect(JSON.stringify(error)).to.not.include(password);
    }
    expect(compareFake).to.not.have.been.called;
    expect(hashFake).to.not.have.been.called;
  });

  it("accepts a password of exactly 10 characters and of exactly 72 bytes", async () => {
    // 36 two-byte characters are 72 bytes.
    for (const password of ["1234567890", "a".repeat(72), "é".repeat(36)])
      expect(await thrownBy({ payload: { ...payload, password } })).to.equal(
        undefined
      );
    expect(hashFake).to.have.been.calledThrice;
  });
});
