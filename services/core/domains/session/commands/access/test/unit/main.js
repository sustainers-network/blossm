import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

let clock;

const project = "some-project";
const network = "some.network";
process.env.GCP_PROJECT = project;
process.env.NETWORK = network;

const token = "some-token";
const session = {
  root: "some-session-root",
  service: "some-session-service",
  network: "some.session-network",
};
const principal = {
  root: "some-principal-root",
  service: "some-principal-service",
  network: "some.principal-network",
};
const account = {
  root: "some-account-root",
  service: "some-account-service",
  network: "some.account-network",
};
const context = { some: "context", session, principal, account };
const claims = {
  iss: "some-iss",
  aud: "some-aud",
  sub: "some-sub",
  exp: "2030-01-01T00:00:00.000Z",
};

// The session as its store holds it.
const stored = (state = { principal, account }) => fake.resolves({ state });
const signing = () => {
  const signFake = fake();
  const signerFake = fake.resolves({
    keyId: "some-key-version",
    signFn: signFake,
  });
  replace(deps, "signer", signerFake);
  const createJwtFake = fake.returns(token);
  replace(deps, "createJwt", createJwtFake);
  return { signFake, signerFake, createJwtFake };
};
const refused = async (state, ctx = context) => {
  const { createJwtFake } = signing();
  try {
    await main({ context: ctx, claims, aggregateFn: stored(state) });
  } catch (e) {
    expect(createJwtFake).to.not.have.been.called;
    return e;
  } finally {
    restore();
  }
};

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(Date.now());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should sign the context it is sent and write nothing", async () => {
    const { signFake, signerFake, createJwtFake } = signing();
    const aggregateFn = stored();

    const result = await main({ context, claims, aggregateFn });

    expect(result).to.deep.equal({
      response: { context },
      tokens: [{ network, type: "access", value: token }],
    });
    expect(aggregateFn).to.have.been.calledWith(session.root);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: claims.iss,
        subject: claims.sub,
        audience: claims.aud,
        expiresAt: claims.exp,
      },
      payload: { context },
      keyId: "some-key-version",
      signFn: match(
        (fn) =>
          fn == signFake &&
          signerFake.calledWith({
            ring: "jwt",
            key: "access",
            location: "global",
            project,
          })
      ),
    });
  });
  it("should take the principal as subject when the claims have none", async () => {
    const { createJwtFake } = signing();
    await main({
      context,
      claims: { ...claims, sub: undefined },
      aggregateFn: stored(),
    });

    expect(createJwtFake.firstCall.args[0].options.subject).to.equal(
      principal.root
    );
  });
  it("should sign for a session with no principal or account", async () => {
    const { createJwtFake } = signing();
    const result = await main({
      context: { session, network: "some.context-network" },
      claims: { ...claims, sub: undefined },
      aggregateFn: stored({}),
    });

    expect(createJwtFake.firstCall.args[0].options.subject).to.be.undefined;
    // The token is for the network in the context.
    expect(result.tokens).to.deep.equal([
      { network: "some.context-network", type: "access", value: token },
    ]);
  });
  it("should keep the old expiry however long signing takes", async () => {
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
    const exp = new Date(Date.now() + 5000).toISOString();

    const {
      tokens: [{ value }],
    } = await main({
      context,
      claims: { ...claims, exp },
      aggregateFn: stored(),
    });

    expect(
      JSON.parse(Buffer.from(value.split(".")[1], "base64url")).exp
    ).to.equal(exp);
  });
  it("should refuse a terminated session", async () => {
    const error = await refused({ principal, account, terminated: "some-date" });
    expect(error.statusCode).to.equal(400);
    expect(error.message).to.equal("This session is terminated.");
  });
  it("should refuse a context that is not the session's", async () => {
    for (const [state, ctx] of [
      // Another principal, by each part of its reference.
      [{ principal: { ...principal, root: "some-other-root" }, account }],
      [{ principal: { ...principal, service: "some-other-service" }, account }],
      [{ principal: { ...principal, network: "some.other-network" }, account }],
      // Another account.
      [{ principal, account: { ...account, root: "some-other-root" } }],
      // A principal or an account the session does not hold.
      [{ account }],
      [{ principal }],
      // A context without the principal or the account the session holds.
      [{ principal, account }, { session, account }],
      [{ principal, account }, { session, principal }],
      // A node key or connection claim cannot be minted through session.access.
      [{ principal, account }, { ...context, key: { root: "some-key" } }],
      [
        { principal, account },
        { ...context, connection: { root: "some-connection" } },
      ],
      // A scene that does not match the session's stored scene.
      [
        { principal, account },
        {
          ...context,
          scene: { root: "some-scene", service: "core", network },
        },
      ],
      [
        {
          principal,
          account,
          scene: { root: "other-scene", service: "core", network },
        },
        {
          ...context,
          scene: { root: "some-scene", service: "core", network },
        },
      ],
    ]) {
      const error = await refused(state, ctx);
      expect(error.statusCode).to.equal(403);
      expect(error.message).to.equal("This context isn't the session's.");
    }
  });
  it("should throw what signing throws", async () => {
    replace(deps, "signer", fake.resolves({}));
    replace(deps, "createJwt", fake.rejects("some-error"));
    try {
      await main({ context, claims, aggregateFn: stored() });
      expect.fail("should have thrown");
    } catch (e) {
      expect(e.message).to.equal("some-error");
    }
  });
});
