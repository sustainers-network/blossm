import * as chai from "chai";
import sinonChai from "sinon-chai";
import { createHash } from "node:crypto";
import { restore, replace, fake, useFakeTimers, stub } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const network = "some.network";
const service = "core";
const project = "some-project";
process.env.NETWORK = network;
process.env.SERVICE = service;
process.env.GCP_PROJECT = project;

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;

const sessionRoot = "11111111-1111-4111-8111-111111111111";
const currentSecret = "a".repeat(43);
const currentToken = `s_${sessionRoot}_${currentSecret}`;
const currentHash = createHash("sha256").update(currentToken).digest("hex");

const oldSecret = "b".repeat(43);
const oldToken = `s_${sessionRoot}_${oldSecret}`;
const oldHash = createHash("sha256").update(oldToken).digest("hex");

const nextRandom = Buffer.alloc(32, 9);
const nextToken = `s_${sessionRoot}_${nextRandom.toString("base64url")}`;
const nextHash = createHash("sha256").update(nextToken).digest("hex");

const now = new Date("2026-12-23T00:00:00.000Z");
let clock;

const principal = { root: "p-1", service, network };
const account = { root: "a-1", service, network };
const device = { type: "desktop", platform: "browser", agent: "ua" };

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
    replace(deps, "randomBytes", fake.returns(nextRandom));
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("rotates the refresh token and mints a fresh 15-minute access token", async () => {
    const signFake = fake();
    const signerFake = fake.resolves({ keyId: "access-2", signFn: signFake });
    const createJwtFake = fake.resolves("fresh-jwt");
    replace(deps, "signer", signerFake);
    replace(deps, "createJwt", createJwtFake);

    const scene = { root: "sc-1", service, network };
    const group = { root: "g-1", service, network };
    const subject = { root: "n-1", domain: "node", service: "system", network };

    const aggregateFn = fake(async (root, opts) => {
      if (opts?.domain === "scene") {
        return { state: { group, subject } };
      }
      if (opts?.domain === "account") {
        return { state: { credentialVersion: 0 } };
      }
      return {
        lastEventNumber: 2,
        state: {
          network,
          device,
          principal,
          account,
          scene,
          refreshHash: currentHash,
          refreshExpires: new Date(now.getTime() + 100000).toISOString(),
          refreshGeneration: 1,
          previousRefreshHashes: [oldHash],
        },
      };
    });

    const result = await main({
      token: currentToken,
      options: { tokenSource: "bearer" },
      aggregateFn,
      logEventsFn: fake(),
      readFactFn: fake(),
    });

    const nextExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();
    expect(result.events).to.deep.equal([
      {
        root: sessionRoot,
        action: "rotate-refresh",
        correctNumber: 3,
        payload: {
          refreshHash: nextHash,
          refreshExpires: nextExpires,
          refreshGeneration: 2,
          previousRefreshHashes: [oldHash, currentHash],
          credentialVersion: 0,
        },
      },
    ]);
    expect(result.response).to.deep.equal({
      context: {
        network,
        session: { root: sessionRoot, service, network },
        device,
        principal,
        account,
        scene,
        group,
        domain: "node",
        node: { root: "n-1", service: "system", network },
      },
      accessToken: "fresh-jwt",
      expiresIn: 900,
      tokenType: "Bearer",
      refreshToken: nextToken,
    });
    expect(result.tokens).to.deep.equal([
      {
        network,
        type: "refresh",
        value: nextToken,
        expires: nextExpires,
        sameSite: "strict",
      },
    ]);
    expect(createJwtFake).to.have.been.calledOnceWith({
      options: {
        issuer: `https://f.${network}`,
        subject: principal.root,
        audience: [network],
        expiresIn: FIFTEEN_MINUTES_MS,
      },
      payload: { context: result.response.context },
      keyId: "access-2",
      signFn: signFake,
    });
  });

  it("omits refreshToken from JSON when tokenSource is cookie", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-1", signFn: fake() }));
    replace(deps, "createJwt", fake.resolves("fresh-jwt"));

    const result = await main({
      token: currentToken,
      options: { tokenSource: "cookie" },
      aggregateFn: fake.resolves({
        lastEventNumber: 0,
        state: {
          network,
          refreshHash: currentHash,
          refreshExpires: new Date(now.getTime() + 100000).toISOString(),
          refreshGeneration: 0,
        },
      }),
      logEventsFn: fake(),
      readFactFn: fake(),
    });

    expect(result.response).to.not.have.property("refreshToken");
    expect(result.tokens[0].sameSite).to.equal("strict");
  });

  it("detects refresh token reuse, records compromise + termination, and throws 401", async () => {
    const logEventsFn = fake.resolves();
    let error;
    try {
      await main({
        token: oldToken,
        aggregateFn: fake.resolves({
          lastEventNumber: 5,
          state: {
            network,
            refreshHash: currentHash,
            refreshExpires: new Date(now.getTime() + 100000).toISOString(),
            refreshGeneration: 2,
            previousRefreshHashes: [oldHash],
          },
        }),
        logEventsFn,
        readFactFn: fake(),
      });
    } catch (e) {
      error = e;
    }

    expect(error.statusCode).to.equal(401);
    expect(error.message).to.equal("This session has been compromised.");
    expect(logEventsFn).to.have.been.calledOnceWith([
      {
        root: sessionRoot,
        action: "compromise",
        correctNumber: 6,
        payload: {
          compromised: now.toISOString(),
          terminated: now.toISOString(),
        },
      },
    ]);
  });

  const reusedState = {
    network,
    refreshHash: currentHash,
    refreshExpires: new Date(now.getTime() + 100000).toISOString(),
    refreshGeneration: 2,
    previousRefreshHashes: [oldHash],
  };
  const compromiseEvent = (correctNumber) => [
    {
      root: sessionRoot,
      action: "compromise",
      correctNumber,
      payload: {
        compromised: now.toISOString(),
        terminated: now.toISOString(),
      },
    },
  ];
  const refused = Object.assign(new Error("refused"), { statusCode: 412 });

  it("retries the compromise write on 412 from the re-read number, without re-checking the rotated hashes", async () => {
    const aggregateFn = stub();
    aggregateFn.onCall(0).resolves({ lastEventNumber: 5, state: reusedState });
    // A rotation took number 6 and pushed the presented hash out of the list.
    aggregateFn.onCall(1).resolves({
      lastEventNumber: 6,
      state: { ...reusedState, previousRefreshHashes: [currentHash] },
    });
    const logEventsFn = stub();
    logEventsFn.onCall(0).rejects(refused);
    logEventsFn.onCall(1).resolves();

    let error;
    try {
      await main({ token: oldToken, aggregateFn, logEventsFn, readFactFn: fake() });
    } catch (e) {
      error = e;
    }

    expect(error.statusCode).to.equal(401);
    expect(error.message).to.equal("This session has been compromised.");
    expect(logEventsFn).to.have.been.calledTwice;
    expect(logEventsFn.firstCall).to.have.been.calledWith(compromiseEvent(6));
    expect(logEventsFn.secondCall).to.have.been.calledWith(compromiseEvent(7));
    expect(aggregateFn.secondCall).to.have.been.calledWith(sessionRoot, {
      notFoundThrows: false,
    });
  });

  it("stops without a second compromise write when the re-read after 412 shows the session already ended", async () => {
    for (const ended of [
      { lastEventNumber: 6, state: { ...reusedState, compromised: now.toISOString() } },
      { lastEventNumber: 6, state: { ...reusedState, terminated: now.toISOString() } },
      undefined,
    ]) {
      const aggregateFn = stub();
      aggregateFn.onCall(0).resolves({ lastEventNumber: 5, state: reusedState });
      aggregateFn.onCall(1).resolves(ended);
      const logEventsFn = fake.rejects(refused);

      let error;
      try {
        await main({ token: oldToken, aggregateFn, logEventsFn, readFactFn: fake() });
      } catch (e) {
        error = e;
      }

      expect(error.statusCode).to.equal(401);
      expect(logEventsFn).to.have.been.calledOnce;
    }
  });

  it("rethrows a compromise write error that is not 412, and 412 after three tries", async () => {
    const aggregateFn = fake.resolves({ lastEventNumber: 5, state: reusedState });

    const broken = Object.assign(new Error("broken"), { statusCode: 500 });
    const brokenFn = fake.rejects(broken);
    let error;
    try {
      await main({ token: oldToken, aggregateFn, logEventsFn: brokenFn });
    } catch (e) {
      error = e;
    }
    expect(error).to.equal(broken);
    expect(brokenFn).to.have.been.calledOnce;

    const refusedFn = fake.rejects(refused);
    try {
      await main({ token: oldToken, aggregateFn, logEventsFn: refusedFn });
    } catch (e) {
      error = e;
    }
    expect(error).to.equal(refused);
    expect(refusedFn).to.have.been.calledThrice;
  });

  it("rejects missing, malformed, unknown, expired, terminated, or revoked-origin sessions", async () => {
    for (const badToken of [undefined, "", "not-a-refresh-token", "s_bad_short"]) {
      let err;
      try {
        await main({ token: badToken, aggregateFn: fake(), logEventsFn: fake() });
      } catch (e) {
        err = e;
      }
      expect(err.statusCode).to.equal(401);
    }

    // Expired
    let expiredErr;
    try {
      await main({
        token: currentToken,
        aggregateFn: fake.resolves({
          lastEventNumber: 0,
          state: {
            network,
            refreshHash: currentHash,
            refreshExpires: new Date(now.getTime() - 1000).toISOString(),
          },
        }),
        logEventsFn: fake(),
      });
    } catch (e) {
      expiredErr = e;
    }
    expect(expiredErr.statusCode).to.equal(401);

    // Terminated
    let termErr;
    try {
      await main({
        token: currentToken,
        aggregateFn: fake.resolves({
          lastEventNumber: 1,
          state: {
            network,
            terminated: now.toISOString(),
            refreshHash: currentHash,
            refreshExpires: new Date(now.getTime() + 10000).toISOString(),
          },
        }),
        logEventsFn: fake(),
      });
    } catch (e) {
      termErr = e;
    }
    expect(termErr.statusCode).to.equal(401);

    // Revoked origin key on satellite network
    let originErr;
    try {
      await main({
        token: currentToken,
        aggregateFn: fake.resolves({
          lastEventNumber: 0,
          state: {
            network: "other.network",
            origin: { root: "k-1" },
            refreshHash: currentHash,
            refreshExpires: new Date(now.getTime() + 10000).toISOString(),
          },
        }),
        logEventsFn: fake(),
        readFactFn: fake.resolves({ body: { valid: false } }),
      });
    } catch (e) {
      originErr = e;
    }
    expect(originErr.statusCode).to.equal(401);
  });

  it("rejects sibling sessions whose credentialVersion lags account.credentialVersion, while allowing the acting session and syncing its version", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-1", signFn: fake() }));
    replace(deps, "createJwt", fake.resolves("fresh-jwt"));

    // Sibling session (v0 vs account v1, changed by another session) -> 401.
    let siblingErr;
    try {
      await main({
        token: currentToken,
        aggregateFn: fake(async (root, opts) => {
          if (opts?.domain === "account") {
            return {
              state: {
                credentialVersion: 1,
                credentialVersionSession: "other-session-root",
              },
            };
          }
          return {
            lastEventNumber: 1,
            state: {
              network,
              account,
              credentialVersion: 0,
              refreshHash: currentHash,
              refreshExpires: new Date(now.getTime() + 10000).toISOString(),
            },
          };
        }),
        logEventsFn: fake(),
      });
    } catch (e) {
      siblingErr = e;
    }
    expect(siblingErr.statusCode).to.equal(401);

    // Acting session (v0 vs account v1, credentialVersionSession === sessionRoot) -> allowed and synced to v1.
    const result = await main({
      token: currentToken,
      options: { tokenSource: "bearer" },
      aggregateFn: fake(async (root, opts) => {
        if (opts?.domain === "account") {
          return {
            state: {
              credentialVersion: 1,
              credentialVersionSession: sessionRoot,
            },
          };
        }
        return {
          lastEventNumber: 1,
          state: {
            network,
            account,
            credentialVersion: 0,
            refreshHash: currentHash,
            refreshExpires: new Date(now.getTime() + 10000).toISOString(),
          },
        };
      }),
      logEventsFn: fake(),
    });
    expect(result.events[0].payload.credentialVersion).to.equal(1);
  });
});
