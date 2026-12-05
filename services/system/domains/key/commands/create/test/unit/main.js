import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, useFakeTimers, stub, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();

const principalRoot = "some-principal-root";

const service = "some-service";
const network = "some-network";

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
    const roleRoot1 = "some-role-root";
    const roleRoot2 = "some-role-root";
    const name = "some-name";
    const nodeRoot = "some-node-root";
    const nodeService = "some-node-service";
    const nodeNetwork = "some-node-network";
    const sceneRoot = "some-scene-root";
    const sceneService = "some-scene-service";
    const sceneNetwork = "some-scene-network";
    const hash = "some-hash";
    const secret = "some-secret;";
    const keyRoot = "some-key-root";

    const payload = {
      name,
      roles: [roleRoot1, roleRoot2],
    };

    const uuidFake = stub()
      .onFirstCall()
      .returns(keyRoot)
      .onSecondCall()
      .returns(principalRoot);

    replace(deps, "uuid", uuidFake);

    const randomStringOfLengthFake = fake.returns(secret);

    replace(deps, "randomStringOfLength", randomStringOfLengthFake);

    const hashFake = fake.returns(hash);

    replace(deps, "hash", hashFake);

    const node = {
      root: nodeRoot,
      service: nodeService,
      network: nodeNetwork,
    };

    const scene = {
      root: sceneRoot,
      service: sceneService,
      network: sceneNetwork,
    };

    const group = { root: "some-group-root", service: "core", network };
    const context = {
      domain: "node",
      node,
      scene,
      group,
    };

    const nodeStateNetwork = "some-node-network";
    const aggregateFnFake = fake.returns({
      state: { network: nodeStateNetwork, verified: "2020-01-01T00:00:00.000Z" },
    });
    const result = await main({
      payload,
      context,
      aggregateFn: aggregateFnFake,
    });

    expect(aggregateFnFake).to.have.been.calledWith(nodeRoot, {
      domain: "node",
      service: nodeService,
      network: nodeNetwork,
    });
    expect(uuidFake).to.have.been.calledTwice;
    expect(uuidFake).to.have.been.calledWith();
    expect(randomStringOfLengthFake).to.have.been.calledOnce;
    expect(randomStringOfLengthFake).to.have.been.calledWith(40);
    expect(hashFake).to.have.been.calledWith(secret);

    expect(result).to.deep.equal({
      events: [
        {
          domain: "principal",
          service: "core",
          action: "add-roles",
          payload: {
            roles: [
              {
                id: roleRoot1,
                subject: {
                  root: nodeRoot,
                  domain: "node",
                  service: nodeService,
                  network: nodeNetwork,
                },
              },
              {
                id: roleRoot2,
                subject: {
                  root: nodeRoot,
                  domain: "node",
                  service: nodeService,
                  network: nodeNetwork,
                },
              },
              // The key joins the scene's group.
              { id: "GroupMember", subject: { ...group, domain: "group" } },
            ],
          },
          root: principalRoot,
        },
        {
          domain: "principal",
          service: "core",
          action: "set-subject",
          payload: {
            subject: { domain: "key", root: keyRoot, service, network },
          },
          root: principalRoot,
        },
        {
          action: "create",
          payload: {
            name: payload.name,
            network: nodeStateNetwork,
            scene,
            domain: {
              ...node,
              name: "node",
            },
            principal: {
              root: principalRoot,
              service: "core",
              network,
            },
            secret: hash,
          },
          root: keyRoot,
        },
      ],
      response: {
        root: keyRoot,
        secret,
        receipt: { key: { root: keyRoot, service, network } },
      },
    });
  });
  it("should throw correctly if not in node", async () => {
    const errorMessage = "some-error";
    const messageFake = fake.throws(errorMessage);
    replace(deps, "forbiddenError", {
      message: messageFake,
    });
    try {
      await main({ context: {} });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(messageFake).to.have.been.calledWith(
        "A key can only be made by a node."
      );
      expect(e.message).to.equal(errorMessage);
    }
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const hashFake = fake.throws(errorMessage);
    replace(deps, "hash", hashFake);
    try {
      await main({ context: { domain: "node", node: "some-node" } });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
  it("should refuse a node whose network hasn't been verified", async () => {
    replace(deps, "hash", fake.returns("some-hash"));
    replace(deps, "randomStringOfLength", fake.returns("some-secret"));
    let error;
    try {
      await main({
        payload: { name: "some-name", roles: ["NodeNetwork"] },
        context: { domain: "node", node: { root: "some-node-root" } },
        aggregateFn: fake.returns({ state: { network: "some.network" } }),
      });
    } catch (e) {
      error = e;
    }
    expect(error && error.statusCode).to.equal(403);
  });
});
