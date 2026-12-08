import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const accountRoot = "some-account-root";
const payload = { password: "some-new-password" };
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

process.env.SERVICE = service;
process.env.NETWORK = network;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (args) => {
  try {
    await main({ payload, context, aggregateFn: fake.resolves(registered), ...args });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  let hashFake;
  beforeEach(() => {
    hashFake = fake.resolves("some-new-hash");
    replace(deps, "hash", hashFake);
  });
  afterEach(() => {
    restore();
  });

  it("replaces the password of a username account with the hash of the new one, on the account's next number", async () => {
    const aggregateFn = fake.resolves(registered);

    const result = await main({ payload, context, aggregateFn });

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
    expect(hashFake).to.have.been.calledOnceWith("some-new-password");
    // Only the hash is written or answered.
    expect(JSON.stringify(result)).to.not.include("some-new-password");
  });

  it("refuses an account that has no username, and hashes nothing", async () => {
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        lastEventNumber: 0,
        state: {
          emailHmac: "some-hmac",
          emailEncrypted: "some-encrypted-email",
          account: {},
          principal: {},
        },
      }),
    });

    expect(error.statusCode).to.equal(400);
    expect(error.toJSON().info).to.deep.equal({ reason: "no-username" });
    expect(hashFake).to.not.have.been.called;
  });

  it("refuses an account whose setup has not finished, and hashes nothing", async () => {
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        lastEventNumber: 0,
        state: { username: "some-username", password: "some-old-hash" },
      }),
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "registering" });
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
      const error = await thrownBy({ payload: { password } });
      expect(error && error.statusCode, password).to.equal(400);
      expect(error.toJSON().info).to.deep.equal({ reason: "password_length" });
      if (password) expect(JSON.stringify(error)).to.not.include(password);
    }
    expect(hashFake).to.not.have.been.called;
  });

  it("accepts a password of exactly 10 characters and of exactly 72 bytes", async () => {
    // 36 two-byte characters are 72 bytes.
    for (const password of ["1234567890", "a".repeat(72), "é".repeat(36)])
      expect(await thrownBy({ payload: { password } })).to.equal(undefined);
    expect(hashFake).to.have.been.calledThrice;
  });
});
