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
const now = new Date("2026-12-23T00:00:00.000Z");
const nowSec = Math.floor(now.getTime() / 1000);
const claims = {
  iss: `https://f.${network}`,
  aud: [network],
  sub: "some-sub",
  exp: nowSec + 600,
};

// The session as its store holds it.
const stored = (state = { principal, account }) => fake.resolves({ state });
const signing = () => {
  const signFake = fake();
  const signerFake = fake.resolves({
    keyId: "access-2",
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
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should sign a short-lived Bearer access token and write nothing", async () => {
    const { signFake, signerFake, createJwtFake } = signing();
    const aggregateFn = stored();

    const result = await main({ context, claims, aggregateFn });

    expect(result).to.deep.equal({
      response: {
        context,
        accessToken: token,
        expiresIn: 600,
        tokenType: "Bearer",
      },
    });
    expect(result).to.not.have.property("tokens");
    expect(aggregateFn).to.have.been.calledWith(session.root);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `https://f.${network}`,
        subject: claims.sub,
        audience: claims.aud,
        expiresAt: claims.exp,
      },
      payload: { context },
      keyId: "access-2",
      signFn: match(
        (fn) =>
          fn == signFake &&
          signerFake.calledWith({
            ring: "jwt",
            key: "access",
            location: "global",
            project,
          }),
      ),
    });
  });
  it("caps access token TTL to 15 minutes when caller claims exp is further out", async () => {
    const { createJwtFake } = signing();
    const result = await main({
      context,
      claims: { ...claims, exp: nowSec + 86400 },
      aggregateFn: stored(),
    });

    expect(createJwtFake.firstCall.args[0].options.expiresAt).to.equal(
      nowSec + 900,
    );
    expect(result.response.expiresIn).to.equal(900);
  });
  it("should take the principal as subject when the claims have none", async () => {
    const { createJwtFake } = signing();
    await main({
      context,
      claims: { ...claims, sub: undefined },
      aggregateFn: stored(),
    });

    expect(createJwtFake.firstCall.args[0].options.subject).to.equal(
      principal.root,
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
    expect(result.response.accessToken).to.equal(token);
  });
  it("should fix expiresAt before signing however long signing takes", async () => {
    const slowly = (value) => async () => {
      clock.tick(10000);
      return value;
    };
    replace(
      deps,
      "signer",
      slowly({
        keyId: "access-2",
        signFn: slowly(Buffer.from("some-signature").toString("base64")),
      }),
    );
    const createJwtFake = fake.resolves(token);
    replace(deps, "createJwt", createJwtFake);
    const exp = nowSec + 5;

    await main({
      context,
      claims: { ...claims, exp },
      aggregateFn: stored(),
    });

    expect(createJwtFake.firstCall.args[0].options.expiresAt).to.equal(exp);
  });
  it("should refuse a terminated or compromised session", async () => {
    for (const state of [
      { principal, account, terminated: "some-date" },
      { principal, account, compromised: "some-date" },
    ]) {
      const error = await refused(state);
      expect(error.statusCode).to.equal(400);
      expect(error.message).to.equal("This session is terminated.");
    }
  });
  it("should refuse a context that is not the session's", async () => {
    for (const [state, ctx] of [
      [{ principal: { ...principal, root: "some-other-root" }, account }],
      [{ principal: { ...principal, service: "some-other-service" }, account }],
      [{ principal: { ...principal, network: "some.other-network" }, account }],
      [{ principal, account: { ...account, root: "some-other-root" } }],
      [{ account }],
      [{ principal }],
      [{ principal, account }, { session, account }],
      [{ principal, account }, { session, principal }],
      [{ principal, account }, { ...context, key: { root: "some-key" } }],
      [
        { principal, account },
        { ...context, connection: { root: "some-connection" } },
      ],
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
