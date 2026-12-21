import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const project = "some-project";
const accountRoot = "some-account-root";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const payload = { password: "some-password" };
const context = { account: { root: accountRoot, service, network }, network: "signed.network" };
// A username account, as the store holds it.
const account = (state) => ({
  root: accountRoot,
  lastEventNumber: 2,
  state: {
    username: "some-username",
    password: "some-password-hash",
    outcome: "registered",
    ...state,
  },
});
const minutesAgo = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();
const stores = ({ held = account(), count } = {}) =>
  fake(async (root) => (root == accountRoot ? held : count));
const stale = () => Object.assign(new Error("Taken."), { statusCode: 412 });
// 20 bytes whose base32 is known (RFC 4648's "12345678901234567890").
const bytes = Buffer.from("12345678901234567890");
const text = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const id = Buffer.from("some-id-of-an-app").toString("hex");

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (held, args = {}) => {
  try {
    await main({
      payload,
      context,
      aggregateFn: stores({ held }),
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
  let encrypt;
  let compareFake;
  beforeEach(() => {
    clock = useFakeTimers({ now, toFake: ["Date"] });
    encrypt = fake.resolves("some-encrypted-secret");
    compareFake = fake.resolves(true);
    replace(deps, "encrypt", encrypt);
    replace(deps, "compare", compareFake);
    // The secret, and what this setting up is known by.
    replace(
      deps,
      "randomBytes",
      fake((length) => (length == 20 ? bytes : Buffer.from("some-id-of-an-app")))
    );
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("makes a secret, answers it once as an app reads it, and keeps it encrypted as waiting, on the account's next number", async () => {
    const logEventsFn = fake.resolves();
    const result = await main({
      payload,
      context,
      aggregateFn: stores(),
      logEventsFn,
      generateRootFn: fake.returns("some-request-id"),
    });

    expect(logEventsFn).to.have.been.calledOnce;
    expect(compareFake).to.have.been.calledOnceWith(
      "some-password",
      "some-password-hash"
    );
    expect(deps.randomBytes.args).to.deep.equal([[20], [16]]);
    expect(encrypt).to.have.been.calledOnceWith({
      message: bytes.toString("hex"),
      key: "secret",
      ring: "authenticator",
      location: "global",
      project,
      format: "base64",
    });
    expect(result).to.deep.equal({
      events: [
        {
          action: "begin-authenticator",
          root: accountRoot,
          correctNumber: 3,
          payload: {
            authenticatorId: id,
            authenticatorPending: "some-encrypted-secret",
          },
        },
      ],
      response: {
        secret: text,
        uri: `otpauth://totp/signed.network:some-username?secret=${text}&issuer=signed.network&algorithm=SHA1&digits=6&period=30`,
      },
    });
    // The secret is in no event as it is.
    expect(JSON.stringify(result.events)).to.not.include(text);
    expect(JSON.stringify(result.events)).to.not.include(bytes.toString("hex"));
  });

  it("names the network alone, and never an email, for an account that has no username or password", async () => {
    const logEventsFn = fake.resolves();
    const result = await main({
      context: { account: context.account },
      aggregateFn: stores({
        held: account({
          username: undefined,
          password: undefined,
          outcome: undefined,
          emailEncrypted: "some-encrypted-email",
        }),
      }),
      logEventsFn,
      generateRootFn: fake.returns("some-request-id"),
    });

    expect(logEventsFn).to.not.have.been.called;
    expect(compareFake).to.not.have.been.called;
    expect(result.response.uri).to.equal(
      `otpauth://totp/${network}?secret=${text}&issuer=${network}&algorithm=SHA1&digits=6&period=30`
    );
  });

  it("refuses a missing, wrong, or over-72-byte password for a password account, and makes no secret", async () => {
    const missing = await thrownBy(account(), { payload: {} });
    expect(missing.statusCode).to.equal(400);
    expect(missing.toJSON().info).to.deep.equal({ reason: "password" });

    restore();
    replace(deps, "encrypt", encrypt);
    replace(deps, "compare", fake.resolves(false));
    const wrong = await thrownBy(account(), {
      payload: { password: "some-wrong-password" },
    });
    expect(wrong.statusCode).to.equal(400);
    expect(wrong.toJSON().info).to.deep.equal({ reason: "password" });

    restore();
    replace(deps, "encrypt", encrypt);
    replace(deps, "compare", fake.resolves(true));
    const tooLong = await thrownBy(account(), {
      payload: { password: "a".repeat(73) },
    });
    expect(tooLong.statusCode).to.equal(400);
    expect(tooLong.toJSON().info).to.deep.equal({ reason: "password" });
    expect(encrypt).to.not.have.been.called;
  });

  it("refuses the sixth password try in fifteen minutes before comparing or encrypting", async () => {
    const logEventsFn = fake.resolves();
    const count = {
      lastEventNumber: 7,
      state: { requests: [1, 2, 3, 4, 5].map(minutesAgo) },
    };

    const error = await thrownBy(account(), {
      aggregateFn: stores({ count }),
      logEventsFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
    expect(logEventsFn).to.not.have.been.called;
    expect(compareFake).to.not.have.been.called;
    expect(encrypt).to.not.have.been.called;

    count.state.requests[0] = minutesAgo(16);
    expect(
      await thrownBy(account(), { aggregateFn: stores({ count }) })
    ).to.be.undefined;
  });

  it("retries counting the attempt when the count number is taken", async () => {
    let taken = 2;
    const logEventsFn = fake(async () => {
      if (taken-- > 0) throw stale();
    });

    expect(await thrownBy(account(), { logEventsFn })).to.be.undefined;
    expect(logEventsFn).to.have.callCount(3);
  });

  it("makes another secret for an account that has one waiting", async () => {
    const result = await main({
      payload,
      context,
      aggregateFn: stores({
        held: account({ authenticatorPending: "some-older-encrypted-secret" }),
      }),
      logEventsFn: fake.resolves(),
      generateRootFn: fake.returns("some-request-id"),
    });
    expect(result.events[0].payload).to.deep.equal({
      authenticatorId: id,
      authenticatorPending: "some-encrypted-secret",
    });
  });

  it("refuses an account that asks for a second proof already, and makes no secret", async () => {
    for (const method of ["email", "app"]) {
      const error = await thrownBy(account({ twoFactor: { method, enabled: true } }));
      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({ reason: "two-factor-enabled" });
    }
    expect(encrypt).to.not.have.been.called;
    // One that turned it off is not refused.
    expect(await thrownBy(account({ twoFactor: { enabled: false } }))).to.be.undefined;
  });

  it("refuses a username account whose setup has not finished", async () => {
    const error = await thrownBy(account({ outcome: undefined }));
    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "registering" });
    expect(encrypt).to.not.have.been.called;
  });
});
