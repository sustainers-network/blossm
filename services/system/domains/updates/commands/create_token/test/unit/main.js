import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, replace, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = Date.parse("2030-01-01T00:00:00.000Z");
const ONE_HOUR = 3600000;
const after = (milliseconds) => new Date(now + milliseconds).toISOString();

const project = "some-project";
process.env.GCP_PROJECT = project;

const context = { some: "context" };
const claims = { iss: "some-iss", sub: "some-sub", aud: "some-aud" };

// The `exp` of the token made for an access token that expires at `exp`,
// asked for at `now`.
const expiryOf = async (exp) => {
  clock.setSystemTime(now);
  const {
    response: { token },
  } = await main({ claims: { ...claims, exp }, context });
  return JSON.parse(Buffer.from(token.split(".")[1], "base64url")).exp;
};

describe("Command unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now);
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should sign the caller's context with the updates key", async () => {
    const signFake = fake();
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const token = "some-token";
    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const result = await main({
      claims: { ...claims, exp: after(2 * ONE_HOUR) },
      context,
    });

    expect(result).to.deep.equal({ response: { token } });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: claims.iss,
        subject: claims.sub,
        audience: claims.aud,
        expiresAt: after(ONE_HOUR),
      },
      payload: {
        context,
      },
      keyId: "some-key-version",
      signFn: match(
        (fn) =>
          fn == signFake &&
          signerFake.calledWith({
            ring: "jwt",
            key: "updates",
            location: "global",
            project,
          })
      ),
    });
  });
  it("should expire at the earlier of an hour from the request and the access token's expiry, however long signing takes", async () => {
    // The real token maker, with a key fetch and a signature that each take
    // ten seconds.
    const slowly = (value) => async () => {
      clock.tick(10000);
      return value;
    };
    replace(
      deps,
      "signer",
      slowly({
        keyId: "some-key-version",
        signFn: slowly(Buffer.from("some-signature").toString("base64")),
      })
    );

    // The access token has longer than an hour: an hour from the request.
    expect(await expiryOf(after(ONE_HOUR + 1))).to.equal(after(ONE_HOUR));
    // It has exactly an hour, or less: its own expiry, as it is written.
    expect(await expiryOf(after(ONE_HOUR))).to.equal(after(ONE_HOUR));
    expect(await expiryOf(after(ONE_HOUR - 1))).to.equal(after(ONE_HOUR - 1));
    expect(await expiryOf("2030-01-01T00:00:05Z")).to.equal(
      "2030-01-01T00:00:05Z"
    );
  });
  it("should make no token for claims with no expiry", async () => {
    replace(deps, "signer", fake.resolves({ signFn: fake() }));
    let result;
    try {
      result = await main({ claims, context });
    } catch (e) {
      // Thrown by the token maker.
    }
    expect(result).to.be.undefined;
  });
});
