import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, match } from "sinon";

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

describe("Command handler unit tests", () => {
  afterEach(() => {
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

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            ...payload,
            device: {
              ...device,
            },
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
      },
      tokens: [{ network, type: "access", value: token }],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `${domain}.${service}.${network}/start`,
        audience: [network],
        expiresIn: 7776000000,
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
  it("should return successfully with context", async () => {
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
    const context = {
      network: nodeNetwork,
    };
    const result = await main({
      payload,
      context,
    });

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            device: {
              ...device,
            },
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
        },
        receipt: {
          session: {
            root,
            service,
            network,
          },
        },
      },
      tokens: [{ network: nodeNetwork, type: "access", value: token }],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `${domain}.${service}.${network}/start`,
        audience: [network, nodeNetwork],
        expiresIn: 7776000000,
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

    expect(result).to.deep.equal({
      events: [
        {
          payload: {
            device: {
              ...device,
            },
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
      },
      tokens: [{ network, type: "access", value: token }],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: `${domain}.${service}.${network}/start`,
        audience: [network],
        expiresIn: 7776000000,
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

    // Only the key is sent, and nothing of the request names it.
    expect(readFactFake).to.have.been.calledOnceWith({
      name: "valid",
      domain: "key",
      service: "system",
      context: { key },
    });
    expect(result.tokens).to.deep.equal([
      { network: nodeNetwork, type: "access", value: token },
    ]);
    expect(result.response.context).to.deep.equal({
      network: nodeNetwork,
      session: { root: "some-root", service, network },
      device,
    });
    expect(createJwtFake).to.have.been.calledOnce;
  });
  it("should refuse a connection whose key is revoked, removed or was never made", async () => {
    const createJwtFake = signs();
    // `key.valid` gives one answer for all three.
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
    // Nothing of the key is in the refusal.
    expect(JSON.stringify(error)).to.not.include(key.root);
    expect(deps.uuid).to.not.have.been.called;
    expect(deps.signer).to.not.have.been.called;
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should refuse a malformed key and not start without one", async () => {
    const createJwtFake = signs();
    for (const malformed of [undefined, null, "", 0, false, "some-key", {}]) {
      // What the real fact answers for a key with no root.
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
        context: { key: malformed },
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
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e).to.equal(error);
    }
    expect(createJwtFake).to.not.have.been.called;
  });
  it("should not check a key when the context has none", async () => {
    signs();
    const readFactFake = fake();
    // No token, and a person's session: on this network, and on another.
    for (const context of [
      undefined,
      {},
      { network },
      { network: nodeNetwork, session: "some-session", principal: "some-principal" },
    ]) {
      const result = await main({ payload, context, readFactFn: readFactFake });
      expect(result.tokens).to.deep.equal([
        { network: context?.network || network, type: "access", value: token },
      ]);
    }
    expect(readFactFake).to.not.have.been.called;
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const uuidFake = fake.throws(errorMessage);
    replace(deps, "uuid", uuidFake);
    try {
      await main({ payload });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
});
