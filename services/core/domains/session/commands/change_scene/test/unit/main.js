import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, fake, stub, match, useFakeTimers } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();

const newSceneRoot = "some-new-scene-root";
const sceneService = "some-scene-service";
const sceneNetwork = "some-scene-network";

const payload = {
  scene: newSceneRoot,
};

const token = "some-token";
const project = "some-projectl";
const sessionRoot = "some-session-root";
const account = "some-account";
const oldDomain = "some-old-domain";
const contextPrincipalRoot = "some-context-principal-root";
const contextPrincipalService = "some-context-principal-service";
const contextPrincipalNetwork = "some-context-principal-network";
const context = {
  account,
  session: {
    root: sessionRoot,
  },
  principal: {
    root: contextPrincipalRoot,
    service: contextPrincipalService,
    network: contextPrincipalNetwork,
  },
  domain: oldDomain,
  [oldDomain]: "some-old-domain",
};
const sceneAggregateRoot = "some-scene-aggregate-root";
const sceneAggregateDomain = "some-scene-aggregate-domain";
const sceneAggregateService = "some-scene-aggregate-service";
const sceneAggregateNetwork = "some-scene-aggregate-network";

const groupPrincipalRoot = "some-group-principal-root";
const groupRoot = "some-group-root";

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

const service = "some-service";
const network = "some-network";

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

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: groupRoot,
            service,
            network,
          }
        },
      });

    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);
    const result = await main({
      payload,
      context,
      claims,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "change-scene",
          correctNumber: 5,
          payload: {
            scene: {
              root: newSceneRoot,
              service,
              network,
            },
          },
          root: sessionRoot,
        },
      ],
      tokens: [{ network, type: "access", value: token }],
    });
    expect(aggregateFake).to.have.been.calledWith(sessionRoot);
    expect(aggregateFake).to.have.been.calledWith(newSceneRoot, {
      domain: "scene",
    });
    expect(queryAggregatesFnFake).to.have.been.calledWith({
      domain: "group",
      queryPairs: [{
        key: "principals.root",
        value: contextPrincipalRoot,
      },
      {
        key: "principals.service",
        value: contextPrincipalService,
      },
      {
        key: "principals.network",
        value: contextPrincipalNetwork,
      }],
    });
    expect(aggregateFake).to.have.callCount(2);
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: iss,
        subject: sub,
        audience: aud,
        expiresIn: Date.parse(exp) - deps.fineTimestamp(),
      },
      payload: {
        context: {
          account,
          session: {
            root: sessionRoot,
          },
          scene: {
            root: newSceneRoot,
            service,
            network,
          },
          domain: sceneAggregateDomain,
          principal: {
            root: contextPrincipalRoot,
            service: contextPrincipalService,
            network: contextPrincipalNetwork,
          },
          [sceneAggregateDomain]: {
            root: sceneAggregateRoot,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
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
  it("should return successfully with network in context", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: groupRoot,
            service,
            network,
          }
        },
      });
    
    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);

    const contextNetwork = "some-context-network";
    const result = await main({
      payload,
      context: {
        ...context,
        network: contextNetwork,
      },
      claims,
      aggregateFn: aggregateFake,
      queryAggregatesFn: queryAggregatesFnFake,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "change-scene",
          correctNumber: 5,
          payload: {
            scene: {
              root: newSceneRoot,
              service,
              network,
            },
          },
          root: sessionRoot,
        },
      ],
      tokens: [{ network: contextNetwork, type: "access", value: token }],
    });
    expect(aggregateFake).to.have.been.calledWith(sessionRoot);
    expect(aggregateFake).to.have.been.calledWith(newSceneRoot, {
      domain: "scene",
    });
    expect(aggregateFake).to.have.callCount(2);
    expect(queryAggregatesFnFake).to.have.been.calledWith({
      domain: "group",
      queryPairs: [{
        key: "principals.root",
        value: contextPrincipalRoot,
      },
      {
        key: "principals.service",
        value: contextPrincipalService,
      },
      {
        key: "principals.network",
        value: contextPrincipalNetwork,
      }],
    });
    expect(createJwtFake).to.have.been.calledWith({
      options: {
        issuer: iss,
        subject: sub,
        audience: aud,
        expiresIn: Date.parse(exp) - deps.fineTimestamp(),
      },
      payload: {
        context: {
          network: contextNetwork,
          account,
          session: {
            root: sessionRoot,
          },
          scene: {
            root: newSceneRoot,
            service,
            network,
          },
          principal: {
            root: contextPrincipalRoot,
            service: contextPrincipalService,
            network: contextPrincipalNetwork,
          },
          domain: sceneAggregateDomain,
          [sceneAggregateDomain]: {
            root: sceneAggregateRoot,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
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
  it("should throw correctly if scene isnt accessible", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "forbiddenError", {
      message: messageFake,
    });

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: "bogus",
            service,
            network,
          }
        },
      });

    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);

    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
        queryAggregatesFn: queryAggregatesFnFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "This scene isn't accessible.",
        {
          info: {
            scene: newSceneRoot,
          },
        }
      );
      expect(e).to.equal(error);
    }
  });
  it("should throw correctly if no scenes", async () => {
    const signature = "some-signature";
    const signFake = fake.returns(signature);
    const signerFake = fake.resolves({
      keyId: "some-key-version",
      signFn: signFake,
    });
    replace(deps, "signer", signerFake);

    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);

    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "forbiddenError", {
      message: messageFake,
    });

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: groupRoot,
            service,
            network,
          }
        },
      });
    
    const queryAggregatesFnFake = fake
      .returns([]);

    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
        queryAggregatesFn: queryAggregatesFnFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "This scene isn't accessible.",
        {
          info: {
            scene: newSceneRoot,
          },
        }
      );
      expect(e).to.equal(error);
    }
  });
  it("should throw correctly if the scene is deleted", async () => {
    const createJwtFake = fake.returns(token);
    replace(deps, "createJwt", createJwtFake);
    replace(deps, "signer", fake.resolves({}));

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          deleted: deps.stringDate(),
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: groupRoot,
            service,
            network,
          }
        },
      });

    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);
    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "badRequestError", {
      message: messageFake,
    });

    let thrown;
    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
        queryAggregatesFn: queryAggregatesFnFake,
      });
    } catch (e) {
      thrown = e;
    }
    expect(thrown).to.equal(error);
    expect(messageFake).to.have.been.calledWith("This scene has been deleted.");
    expect(createJwtFake).to.not.have.been.called;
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

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: { terminated: deps.stringDate() } })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {
            root: groupRoot,
            service,
            network,
          }
        },
      });

    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);
    const error = "some-error";
    const messageFake = fake.returns(error);
    replace(deps, "badRequestError", {
      message: messageFake,
    });

    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
        queryAggregatesFn: queryAggregatesFnFake,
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

    const aggregateFake = stub()
      .onFirstCall()
      .returns({ state: {}, lastEventNumber: 4 })
      .onSecondCall()
      .returns({
        state: {
          subject: {
            domain: sceneAggregateDomain,
            service: sceneAggregateService,
            network: sceneAggregateNetwork,
            root: sceneAggregateRoot,
          },
          group: {  
            root: groupRoot,
            service,
            network,
          }
        },
      });

    const queryAggregatesFnFake = fake
      .returns([{
        root: groupRoot,
        service,
        network,
      }]);
    try {
      await main({
        payload,
        context,
        claims,
        aggregateFn: aggregateFake,
        queryAggregatesFn: queryAggregatesFnFake,
      });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
  it("should never let a scene's subject replace part of the token", async () => {
    const session = { root: sessionRoot };
    const principal = { root: contextPrincipalRoot };
    const held = { root: "some-held-root" };
    for (const domain of ["principal", "session", "held", "scene", "domain"]) {
      const createJwtFake = fake.returns(token);
      replace(deps, "createJwt", createJwtFake);
      replace(deps, "signer", fake.resolves({}));
      await main({
        payload,
        context: { session, principal, held },
        claims,
        aggregateFn: stub()
          .onFirstCall()
          .returns({ state: {} })
          .onSecondCall()
          .returns({
            state: {
              subject: { domain, root: "some-chosen-root" },
              group: { root: groupRoot, service, network },
            },
          }),
        queryAggregatesFn: fake.returns([{ root: groupRoot, service, network }]),
      });
      expect(createJwtFake.firstCall.args[0].payload.context, domain).to.deep.equal({
        session,
        principal,
        held,
        scene: { root: payload.scene, service, network },
        domain,
      });
      restore();
    }
  });
});
