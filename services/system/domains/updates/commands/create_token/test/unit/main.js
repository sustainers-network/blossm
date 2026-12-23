import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake, replace, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = Date.parse("2030-01-01T00:00:00.000Z");
const nowSec = Math.floor(now / 1000);
const ONE_HOUR_SEC = 3600;

const project = "some-project";
const network = "some.network";
process.env.GCP_PROJECT = project;
process.env.NETWORK = network;

const context = { some: "context" };
const claims = {
  iss: `https://f.${network}`,
  sub: "some-sub",
  aud: [network],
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
      keyId: "updates-2",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const token = "some-token";
    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const result = await main({
      claims: { ...claims, exp: nowSec + 2 * ONE_HOUR_SEC },
      context,
    });

    expect(result).to.deep.equal({ response: { token } });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: claims.iss,
        subject: claims.sub,
        audience: claims.aud,
        expiresAt: nowSec + ONE_HOUR_SEC,
      },
      payload: {
        context,
      },
      keyId: "updates-2",
      signFn: match(
        (fn) =>
          fn == signFake &&
          signerFake.calledWith({
            ring: "jwt",
            key: "updates",
            location: "global",
            project,
          }),
      ),
    });
  });
  it("should expire at the earlier of an hour from the request and the access token's expiry, however long signing takes", async () => {
    const slowly = (value) => async () => {
      clock.tick(10000);
      return value;
    };
    replace(
      deps,
      "signer",
      slowly({
        keyId: "updates-2",
        signFn: slowly(Buffer.from("some-signature").toString("base64")),
      }),
    );
    const createJwtFake = fake.resolves("some-token");
    replace(deps, "createJwt", createJwtFake);

    const expiryOf = async (exp) => {
      clock.setSystemTime(now);
      createJwtFake.resetHistory();
      await main({ claims: { ...claims, exp }, context });
      return createJwtFake.firstCall.args[0].options.expiresAt;
    };

    expect(await expiryOf(nowSec + ONE_HOUR_SEC + 10)).to.equal(
      nowSec + ONE_HOUR_SEC,
    );
    expect(await expiryOf(nowSec + ONE_HOUR_SEC)).to.equal(
      nowSec + ONE_HOUR_SEC,
    );
    expect(await expiryOf(nowSec + ONE_HOUR_SEC - 10)).to.equal(
      nowSec + ONE_HOUR_SEC - 10,
    );
    expect(await expiryOf(nowSec + 5)).to.equal(nowSec + 5);
  });
  it("should pass undefined expiresAt when claims have no expiry", async () => {
    replace(deps, "signer", fake.resolves({ signFn: fake() }));
    const createJwtFake = fake.rejects(new Error("expiresAt required"));
    replace(deps, "createJwt", createJwtFake);
    let result;
    try {
      result = await main({ claims, context });
    } catch (e) {
      // Thrown by the token maker.
    }
    expect(result).to.be.undefined;
    expect(createJwtFake.firstCall.args[0].options.expiresAt).to.be.undefined;
  });
});
