import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const project = "some-project";
const accountRoot = "some-account-root";
const context = { account: { root: accountRoot, service, network }, network: "signed.network" };
// A username account, as the store holds it.
const account = (state) => ({
  root: accountRoot,
  lastEventNumber: 2,
  state: { username: "some-username", outcome: "registered", ...state },
});
// 20 bytes whose base32 is known (RFC 4648's "12345678901234567890").
const bytes = Buffer.from("12345678901234567890");
const text = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
const id = Buffer.from("some-id-of-an-app").toString("hex");

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (held) => {
  try {
    await main({ context, aggregateFn: fake.resolves(held) });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  let encrypt;
  beforeEach(() => {
    encrypt = fake.resolves("some-encrypted-secret");
    replace(deps, "encrypt", encrypt);
    // The secret, and what this setting up is known by.
    replace(
      deps,
      "randomBytes",
      fake((length) => (length == 20 ? bytes : Buffer.from("some-id-of-an-app")))
    );
  });
  afterEach(() => {
    restore();
  });

  it("makes a secret, answers it once as an app reads it, and keeps it encrypted as waiting, on the account's next number", async () => {
    const result = await main({ context, aggregateFn: fake.resolves(account()) });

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

  it("names the network alone, and never an email, for an account that has no username", async () => {
    const result = await main({
      context: { account: context.account },
      aggregateFn: fake.resolves(
        account({ username: undefined, outcome: undefined, emailEncrypted: "some-encrypted-email" })
      ),
    });

    expect(result.response.uri).to.equal(
      `otpauth://totp/${network}?secret=${text}&issuer=${network}&algorithm=SHA1&digits=6&period=30`
    );
  });

  it("makes another secret for an account that has one waiting", async () => {
    const result = await main({
      context,
      aggregateFn: fake.resolves(
        account({ authenticatorPending: "some-older-encrypted-secret" })
      ),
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
