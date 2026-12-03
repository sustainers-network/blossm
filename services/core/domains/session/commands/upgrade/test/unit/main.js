import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, fake, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();

const principalRoot = "some-principal-root";
const principalService = "some-principal-service";
const principalNetwork = "some-principal-network";

const payload = {
  principal: {
    root: principalRoot,
    service: principalService,
    network: principalNetwork,
  },
};

const token = "some-token";
const project = "some-projectl";
const root = "some-root";
const contextSessionService = "some-context-session-service";
const contextSessionNetwork = "some-context-session-network";
const context = {
  session: {
    root,
    service: contextSessionService,
    network: contextSessionNetwork,
  },
};
const service = "some-service";
const network = "some-network";

const iss = "some-iss";
const aud = "some-aud";
const sub = "some-sub";
const exp = deps.stringFromDate(new Date(deps.fineTimestamp() + 300));
const claims = {
  iss,
  aud,
  sub,
  exp,
};

process.env.GCP_PROJECT = project;
process.env.SERVICE = service;
process.env.NETWORK = network;

describe("Command handler unit tests", () => {
  beforeEach(() => {
    clock = useFakeTimers(now.getTime());
  });
  afterEach(() => {
    clock.restore();
    restore();
  });
  it("should return successfully with sub in claims and principal in payload", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { upgraded: false },
    });

    const result = await main({
      payload,
      context,
      claims,
      aggregateFn: aggregateFake,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "upgrade",
          correctNumber: 5,
          payload: {
            principal: {
              root: principalRoot,
              service: principalService,
              network: principalNetwork,
            },
          },
          root,
        },
      ],
      response: {
        context: {
          ...context,
          principal: {
            root: principalRoot,
            service: principalService,
            network: principalNetwork,
          },
        },
      },
      tokens: [{ network, type: "access", value: token }],
    });
    expect(aggregateFake).to.have.been.calledWith(root);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: iss,
        subject: sub,
        audience: aud,
        expiresIn: Date.parse(exp) - deps.fineTimestamp(),
      },
      payload: {
        context: {
          ...context,
          principal: {
            root: principalRoot,
            service: principalService,
            network: principalNetwork,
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
  it("should return successfully with sub in claims, no principal in payload", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { upgraded: false },
    });

    const result = await main({
      payload: { a: 1 },
      context,
      claims,
      aggregateFn: aggregateFake,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "upgrade",
          correctNumber: 5,
          payload: {
            a: 1,
          },
          root,
        },
      ],
      response: {
        context: {
          ...context,
          a: 1,
        },
      },
      tokens: [{ network, type: "access", value: token }],
    });
    expect(aggregateFake).to.have.been.calledWith(root);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: iss,
        subject: sub,
        audience: aud,
        expiresIn: Date.parse(exp) - deps.fineTimestamp(),
      },
      payload: {
        context: {
          ...context,
          a: 1,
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
  it("should return successfully with no sub in claims, network in context", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { upgraded: false },
    });

    const contextNetwork = "some-context-network";
    const result = await main({
      payload,
      context: { ...context, network: contextNetwork },
      claims: {
        iss,
        aud,
        exp,
      },
      aggregateFn: aggregateFake,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "upgrade",
          correctNumber: 5,
          payload: {
            principal: {
              root: principalRoot,
              service: principalService,
              network: principalNetwork,
            },
          },
          root,
        },
      ],
      response: {
        context: {
          ...context,
          network: contextNetwork,
          principal: {
            root: principalRoot,
            service: principalService,
            network: principalNetwork,
          },
        },
      },
      tokens: [{ network: contextNetwork, type: "access", value: token }],
    });
    expect(aggregateFake).to.have.been.calledWith(root);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: iss,
        subject: principalRoot,
        audience: aud,
        expiresIn: Date.parse(exp) - deps.fineTimestamp(),
      },
      payload: {
        context: {
          ...context,
          network: contextNetwork,
          principal: {
            root: principalRoot,
            service: principalService,
            network: principalNetwork,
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
  it("should return empty if payload is empty", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { terminated: deps.stringDate() },
    });

    const response = await main({
      payload: {},
      context,
      aggregateFn: aggregateFake,
    });
    expect(response).to.deep.equal();
  });
  it("should throw correctly if session terminated", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { terminated: deps.stringDate() },
    });

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "badRequestError", {
      message: messageFake,
    });

    try {
      await main({
        payload,
        context,
        aggregateFn: aggregateFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "This session is terminated."
      );
      expect(e).to.equal(error);
    }
  });

  it("should throw correctly", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const errorMessage = "some-error";
    const createJwtFake = fake.rejects(errorMessage);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = fake.returns({
      lastEventNumber: 4,
      state: { upgraded: false },
    });

    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
});
