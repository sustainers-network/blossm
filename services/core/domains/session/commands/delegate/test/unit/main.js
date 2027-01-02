import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const network = "some.network";
const project = "some-project";
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

const session = { root: "s-1", service: "core", network };
const principal = { root: "p-1", service: "core", network };
const account = { root: "a-1", service: "core", network };
const context = { session, principal, account, network };

const now = new Date("2026-12-23T00:00:00.000Z");
const nowSec = Math.floor(now.getTime() / 1000);
let clock;

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("mints a short-lived RFC 8693 delegated agent Bearer token with no cookie", async () => {
    const signFake = fake();
    replace(deps, "signer", fake.resolves({ keyId: "access-2", signFn: signFake }));
    const createJwtFake = fake.resolves("delegated-jwt");
    replace(deps, "createJwt", createJwtFake);

    const result = await main({
      payload: {
        agent: "agent:planner",
        scopes: ["item.shop:create", "item.shop:read"],
        allowedRoots: ["r-1", "r-2"],
        maxCost: 10,
      },
      context,
      claims: {
        sub: principal.root,
        aud: [network],
        exp: nowSec + 900,
      },
      aggregateFn: fake.resolves({ state: { principal, account } }),
    });

    expect(result).to.deep.equal({
      response: {
        accessToken: "delegated-jwt",
        expiresIn: 300,
        tokenType: "Bearer",
        act: { sub: "agent:planner" },
        scopes: ["item.shop:create", "item.shop:read"],
        allowedRoots: ["r-1", "r-2"],
        maxCost: 10,
      },
    });
    expect(result).to.not.have.property("tokens");
    expect(createJwtFake).to.have.been.calledOnceWith({
      options: {
        issuer: `https://f.${network}`,
        subject: principal.root,
        audience: [network],
        expiresAt: nowSec + 300,
      },
      payload: {
        context,
        act: { sub: "agent:planner" },
        scopes: ["item.shop:create", "item.shop:read"],
        allowedRoots: ["r-1", "r-2"],
        maxCost: 10,
      },
      keyId: "access-2",
      signFn: signFake,
    });
  });

  it("chains act and enforces strict attenuation when re-delegating", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-2", signFn: fake() }));
    const createJwtFake = fake.resolves("sub-delegated-jwt");
    replace(deps, "createJwt", createJwtFake);

    const parentClaims = {
      sub: principal.root,
      aud: [network],
      exp: nowSec + 120,
      act: { sub: "agent:planner" },
      scopes: ["item.shop:*"],
      allowedRoots: ["r-1", "r-2"],
      maxCost: 10,
    };

    const result = await main({
      payload: {
        agent: "agent:worker",
        scopes: ["item.shop:read"],
        allowedRoots: ["r-1"],
        maxCost: 5,
        expiresIn: 600,
      },
      context,
      claims: parentClaims,
      aggregateFn: fake.resolves({ state: { principal, account } }),
    });

    expect(result.response.act).to.deep.equal({
      sub: "agent:worker",
      act: { sub: "agent:planner" },
    });
    // Capped at caller's remaining 120s.
    expect(result.response.expiresIn).to.equal(120);
    expect(result.response.allowedRoots).to.deep.equal(["r-1"]);
    expect(result.response.maxCost).to.equal(5);
    expect(createJwtFake.firstCall.args[0].options.expiresAt).to.equal(
      nowSec + 120,
    );
  });

  it("rejects sibling sessions whose credentialVersion lags the account's, while allowing the acting session", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-2", signFn: fake() }));
    replace(deps, "createJwt", fake.resolves("delegated-jwt"));

    const aggregateFnFor = (credentialVersionSession) =>
      fake(async (root, opts) =>
        opts?.domain === "account"
          ? { state: { credentialVersion: 1, credentialVersionSession } }
          : { state: { principal, account, credentialVersion: 0 } },
      );
    const args = {
      payload: { agent: "agent:planner", scopes: ["item.shop:read"] },
      context,
      claims: { exp: nowSec + 900 },
    };

    // Sibling session: another session changed the credential.
    const siblingFn = aggregateFnFor("other-session-root");
    let err;
    try {
      await main({ ...args, aggregateFn: siblingFn });
    } catch (e) {
      err = e;
    }
    expect(err.statusCode).to.equal(400);
    expect(err.message).to.equal("This session is terminated.");
    expect(deps.createJwt).to.not.have.been.called;
    expect(siblingFn).to.have.been.calledWith(account.root, {
      domain: "account",
      service: account.service,
      network: account.network,
      notFoundThrows: false,
    });

    // Acting session: the one that changed the credential keeps working.
    const result = await main({
      ...args,
      aggregateFn: aggregateFnFor(session.root),
    });
    expect(result.response.accessToken).to.equal("delegated-jwt");
  });

  it("rejects a context carrying a key, a connection, or a scene that is not the session's", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-2", signFn: fake() }));
    replace(deps, "createJwt", fake.resolves("delegated-jwt"));

    const scene = { root: "sc-1", service: "core", network };
    const aggregateFn = fake.resolves({ state: { principal, account, scene } });
    const args = {
      payload: { agent: "agent:planner", scopes: ["item.shop:read"] },
      claims: { exp: nowSec + 900 },
      aggregateFn,
    };

    for (const extra of [
      { key: { root: "k-1" } },
      { connection: { root: "c-1" } },
      { scene: { root: "sc-stale", service: "core", network } },
    ]) {
      let err;
      try {
        await main({ ...args, context: { ...context, ...extra } });
      } catch (e) {
        err = e;
      }
      expect(err.statusCode).to.equal(403);
      expect(err.message).to.equal("This context isn't the session's.");
    }
    expect(deps.createJwt).to.not.have.been.called;

    // The session's own scene is signed for.
    const result = await main({ ...args, context: { ...context, scene } });
    expect(result.response.accessToken).to.equal("delegated-jwt");
  });

  it("rejects scope escalation, root escalation, cost escalation, and depth > 4", async () => {
    const aggregateFn = fake.resolves({ state: { principal, account } });
    const baseClaims = {
      sub: principal.root,
      aud: [network],
      exp: nowSec + 600,
      act: { sub: "agent:planner" },
      scopes: ["item.shop:read"],
      allowedRoots: ["r-1"],
      maxCost: 10,
    };

    for (const [payload, claims, expectedMsg] of [
      [
        { agent: "agent:w", scopes: ["item.shop:delete"] },
        baseClaims,
        "Requested scopes exceed caller's scopes.",
      ],
      [
        { agent: "agent:w", scopes: ["item.shop:read"], allowedRoots: ["r-99"] },
        baseClaims,
        "Requested roots exceed caller's allowed roots.",
      ],
      [
        { agent: "agent:w", scopes: ["item.shop:read"], maxCost: 20 },
        baseClaims,
        "Requested maxCost exceeds caller's limit.",
      ],
      [
        { agent: "agent:w", scopes: ["item.shop:read"] },
        {
          ...baseClaims,
          act: { sub: "a4", act: { sub: "a3", act: { sub: "a2", act: { sub: "a1" } } } },
        },
        "Delegation depth limit reached.",
      ],
    ]) {
      let err;
      try {
        await main({ payload, context, claims, aggregateFn });
      } catch (e) {
        err = e;
      }
      expect(err.statusCode).to.equal(403);
      expect(err.message).to.equal(expectedMsg);
    }
  });
});
