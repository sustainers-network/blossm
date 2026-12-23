import * as chai from "chai";
import sinonChai from "sinon-chai";
import { createHash } from "node:crypto";
import { restore, replace, fake, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const device = { some: "device" };
const payload = { device };
const domain = "some-domain";
const service = "some-service";
const network = "some-network";
const token = "some-token";
const project = "some-projectl";

process.env.DOMAIN = domain;
process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const fixedRandom = Buffer.alloc(32, 7);
const fixedSecret = fixedRandom.toString("base64url");
const expectedRefresh = (root) => `s_${root}_${fixedSecret}`;
const expectedHash = (root) =>
  createHash("sha256").update(expectedRefresh(root)).digest("hex");

let clock;
const now = new Date("2026-12-23T00:00:00.000Z");

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
    replace(deps, "randomBytes", fake.returns(fixedRandom));
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should return successfully", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const root = "some-root";
    const uuidFake = fake.returns(root);
    replace(deps, "uuid", uuidFake);

    const result = await main({
      payload,
    });

    const refreshToken = expectedRefresh(root);
    const refreshExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            ...payload,
            device: {
              ...device,
            },
            network,
            refreshHash: expectedHash(root),
            refreshExpires,
            refreshGeneration: 0,
          },
          action: "start",
          correctNumber: 0,
          root,
        },
      ],
      response: {
        context: {
          network,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
        },
        receipt: {
          session: {
            root,
            service,
            network,
          },
        },
        accessToken: token,
        expiresIn: 900,
        tokenType: "Bearer",
        refreshToken,
      },
      tokens: [
        {
          network,
          type: "refresh",
          value: refreshToken,
          expires: refreshExpires,
          sameSite: "strict",
        },
      ],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `https://f.${network}`,
        audience: [network],
        expiresIn: FIFTEEN_MINUTES_MS,
      },
      payload: {
        context: {
          network,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
        },
      },
      keyId: "some-key-version",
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
  it("omits refreshToken from JSON response for browser devices (HttpOnly cookie only)", async () => {
    replace(deps, "signer", fake.resolves({ keyId: "access-1", signFn: fake() }));
    replace(deps, "createJwt", fake.returns(token));
    replace(deps, "uuid", fake.returns("browser-root"));

    const result = await main({
      payload: {
        device: { type: "desktop", platform: "browser", agent: "ua" },
      },
    });

    expect(result.response).to.not.have.property("refreshToken");
    expect(result.response.accessToken).to.equal(token);
    expect(result.tokens[0].type).to.equal("refresh");
    expect(result.tokens[0].sameSite).to.equal("strict");
  });
  it("should return successfully for a session that another network's key started", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const root = "some-root";
    const uuidFake = fake.returns(root);
    replace(deps, "uuid", uuidFake);

    const nodeNetwork = "some-node-network";
    const origin = { root: "some-key-root" };
    const context = {
      network: nodeNetwork,
      origin,
      session: "some-session",
      principal: "some-principal",
    };
    const readFactFake = fake.resolves({ body: { valid: true } });
    const result = await main({
      payload,
      context,
      readFactFn: readFactFake,
    });

    const refreshToken = expectedRefresh(root);
    const refreshExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();

    // The origin is checked as the key it is, and carried on.
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "valid",
      domain: "key",
      service: "system",
      context: { origin },
    });

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            device: {
              ...device,
            },
            network: nodeNetwork,
            origin,
            refreshHash: expectedHash(root),
            refreshExpires,
            refreshGeneration: 0,
          },
          action: "start",
          correctNumber: 0,
          root,
        },
      ],
      response: {
        context: {
          network: nodeNetwork,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
          origin,
        },
        receipt: {
          session: {
            root,
            service,
            network,
          },
        },
        accessToken: token,
        expiresIn: 900,
        tokenType: "Bearer",
        refreshToken,
      },
      tokens: [
        {
          network: nodeNetwork,
          type: "refresh",
          value: refreshToken,
          expires: refreshExpires,
          sameSite: "strict",
        },
      ],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `https://f.${network}`,
        audience: [network, nodeNetwork],
        expiresIn: FIFTEEN_MINUTES_MS,
      },
      payload: {
        context: {
          network: nodeNetwork,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
          origin,
        },
      },
      keyId: "some-key-version",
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
  it("should return successfully with context on same network", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const root = "some-root";
    const uuidFake = fake.returns(root);
    replace(deps, "uuid", uuidFake);

    const context = { network };
    const result = await main({
      payload,
      context,
    });

    const refreshToken = expectedRefresh(root);
    const refreshExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            device: {
              ...device,
            },
            network,
            refreshHash: expectedHash(root),
            refreshExpires,
            refreshGeneration: 0,
          },
          action: "start",
          correctNumber: 0,
          root,
        },
      ],
      response: {
        receipt: {
          session: {
            root,
            service,
            network,
          },
        },
        context: {
          network,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
        },
        accessToken: token,
        expiresIn: 900,
        tokenType: "Bearer",
        refreshToken,
      },
      tokens: [
        {
          network,
          type: "refresh",
          value: refreshToken,
          expires: refreshExpires,
          sameSite: "strict",
        },
      ],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `https://f.${network}`,
        audience: [network],
        expiresIn: FIFTEEN_MINUTES_MS,
      },
      payload: {
        context: {
          network,
          session: {
            root,
            service,
            network,
          },
          device: {
            ...device,
          },
        },
      },
      keyId: "some-key-version",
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
  // A node's connection token: the key that opened it, and the node's network.
  const key = { root: "some-key-root", service: "some-key-service", network };
  const nodeNetwork = "some-node-network";
  const signs = () => {
    const createJwtFake = fake.returns(token);
    replace(deps, "signer", fake.resolves({ keyId: "some-key-version" }));
    replace(deps, "createJwt", createJwtFake);
    replace(deps, "uuid", fake.returns("some-root"));
    return createJwtFake;
  };
  it("should start a session for a connection whose key is valid", async () => {
    const createJwtFake = signs();
    const readFactFake = fake.resolves({ body: { valid: true } });

    const result = await main({
      payload,
      context: {
        network: nodeNetwork,
        key,
        connection: "some-connection",
        principal: "some-principal",
      },
      readFactFn: readFactFake,
    });

    const refreshExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "valid",
      domain: "key",
      service: "system",
      context: { origin: key },
    });
    expect(result.tokens).to.deep.equal([
      {
        network: nodeNetwork,
        type: "refresh",
        value: expectedRefresh("some-root"),
        expires: refreshExpires,
        sameSite: "strict",
      },
    ]);
    const context = {
      network: nodeNetwork,
      session: { root: "some-root", service, network },
      device,
      origin: { root: key.root },
    };
    expect(result.response.context).to.deep.equal(context);
    expect(createJwtFake).to.have.been.calledOnce;
    expect(createJwtFake.firstCall.args[0].payload).to.deep.equal({ context });
  });
  it("should refuse a connection whose key is revoked, removed or was never made", async () => {
    const createJwtFake = signs();
    const readFactFake = fake.resolves({ body: { valid: false } });
    let error;
    try {
      await main({
        payload,
        context: { network: nodeNetwork, key },
        readFactFn: readFactFake,
      });
    } catch (e) {
      error = e;
    }
    expect(error.statusCode).to.equal(401);
    expect(error.message).to.equal("This key isn't valid.");
    expect(JSON.stringify(error)).to.not.include(key.root);
    expect(deps.uuid).to.not.have.been.called;
    expect(deps.signer).to.not.have.been.called;
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should refuse a malformed key and not start without one", async () => {
    const createJwtFake = signs();
    for (const malformed of [undefined, null, "", 0, false, "some-key", {}]) {
      const readFactFake = fake.resolves({ body: { valid: false } });
      let error;
      try {
        await main({
          payload,
          context: { network: nodeNetwork, key: malformed },
          readFactFn: readFactFake,
        });
      } catch (e) {
        error = e;
      }
      expect(readFactFake).to.have.been.calledOnceWith({
        name: "valid",
        domain: "key",
        service: "system",
        context: { origin: malformed },
      });
      expect(error.statusCode).to.equal(401);
    }
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should refuse when the answer is anything but valid", async () => {
    const createJwtFake = signs();
    for (const read of [
      undefined,
      {},
      { body: {} },
      { body: { valid: "true" } },
      { body: { valid: 1 } },
      { body: true },
    ]) {
      let error;
      try {
        await main({
          payload,
          context: { key },
          readFactFn: fake.resolves(read),
        });
      } catch (e) {
        error = e;
      }
      expect(error.statusCode).to.equal(401);
    }
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should not start when the key can't be checked", async () => {
    const createJwtFake = signs();
    const error = new Error("some-error");
    try {
      await main({
        payload,
        context: { key },
        readFactFn: fake.rejects(error),
      });
      expect(2).to.equal(3);
    } catch (e) {
      expect(e).to.equal(error);
    }
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should not check a key for a start on this network with none", async () => {
    signs();
    const readFactFake = fake();
    const refreshExpires = new Date(now.getTime() + NINETY_DAYS_MS).toISOString();
    for (const context of [
      undefined,
      {},
      { network },
      { network, session: "some-session", principal: "some-principal" },
      { origin: { root: "some-key-root" } },
      { network, origin: { root: "some-key-root" } },
    ]) {
      const result = await main({ payload, context, readFactFn: readFactFake });
      expect(result.tokens).to.deep.equal([
        {
          network,
          type: "refresh",
          value: expectedRefresh("some-root"),
          expires: refreshExpires,
          sameSite: "strict",
        },
      ]);
      expect(result.response.context).to.deep.equal({
        network,
        session: { root: "some-root", service, network },
        device,
      });
    }
    expect(readFactFake).to.not.have.been.called;
  });
  it("should refuse another network's session whose origin is revoked, missing or malformed", async () => {
    const createJwtFake = signs();
    const session = {
      network: nodeNetwork,
      session: "some-session",
      principal: "some-principal",
    };
    for (const context of [
      session,
      { network: nodeNetwork },
      { ...session, origin: { root: "some-revoked-key-root" } },
      { ...session, origin: undefined },
      { ...session, origin: null },
      { ...session, origin: "some-key-root" },
      { ...session, origin: {} },
    ]) {
      const readFactFake = fake.resolves({ body: { valid: false } });
      let error;
      try {
        await main({ payload, context, readFactFn: readFactFake });
      } catch (e) {
        error = e;
      }
      expect(readFactFake).to.have.been.calledOnceWith({
        name: "valid",
        domain: "key",
        service: "system",
        context: { origin: context.origin },
      });
      expect(error.statusCode).to.equal(401);
      expect(error.message).to.equal("This key isn't valid.");
    }
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should check a connection's key and not an origin sent beside it", async () => {
    signs();
    const readFactFake = fake.resolves({ body: { valid: true } });
    const result = await main({
      payload,
      context: {
        network: nodeNetwork,
        key,
        origin: { root: "some-other-key-root" },
      },
      readFactFn: readFactFake,
    });
    expect(readFactFake.firstCall.args[0].context).to.deep.equal({ origin: key });
    expect(result.response.context.origin).to.deep.equal({ root: key.root });
  });
  it("should accept device.agent at 512 characters and refuse over 512 characters", async () => {
    signs();
    const ok = await main({
      payload: {
        device: {
          type: "desktop",
          platform: "browser",
          agent: "a".repeat(512),
        },
      },
    });
    expect(ok.response.context.device.agent).to.have.length(512);

    let error;
    try {
      await main({
        payload: {
          device: {
            type: "desktop",
            platform: "browser",
            agent: "a".repeat(513),
          },
        },
      });
    } catch (e) {
      error = e;
    }
    expect(error.statusCode).to.equal(400);
    expect(error.message).to.equal("Device agent is too long.");
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const uuidFake = fake.throws(errorMessage);
    replace(deps, "uuid", uuidFake);
    try {
      await main({ payload });
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
});
