import * as chai from "chai";
import sinonChai from "sinon-chai";
import { replace, restore, fake, stub } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const subjectRoot = "some-subject-root";
const subjectDomain = "some-subject-domain";
const subjectService = "some-subject-service";
const subjectNetwork = "some-subject-network";
const payload = {
  subject: {
    root: subjectRoot,
    domain: subjectDomain,
    service: subjectService,
    network: subjectNetwork,
  }
};
// Worked out from the subject, the same every time.
const root = "e2c66d1f-5bd8-41e9-992f-ad095db87efb";
const aggregateFn = async () => undefined;
const service = "some-service";
const network = "some-network";
const contextSessionRoot = "some-context-session-root";
const contextSession = {
  root: contextSessionRoot,
};
const principalRoot = "some-principal-root";
const principalService = "some-principal-service";
const principalNetwork = "some-principal-network";
const groupRoot = "some-group-root";

const context = {
  session: contextSession,
};

process.env.SERVICE = service;
process.env.NETWORK = network;

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should return successfully", async () => {
    const uuid = "some-uuid";
    const uuidFake = stub()
      .onFirstCall()
      .returns(groupRoot)
      .onSecondCall()
      .returns(uuid);
    replace(deps, "uuid", uuidFake);

    const _tokens = "some-tokens";
    const newContext = "some-new-context";
    const commandFnFake = fake.returns({
      body: { _tokens, context: newContext },
    });

    const result = await main({
      payload,
      context,
      commandFn: commandFnFake,
      aggregateFn,
    });

    expect(result).to.deep.equal({
      events: [
        {
          action: "register",
          payload: {
            subject: {
              domain: subjectDomain,
              root: subjectRoot,
              service: subjectService,
              network: subjectNetwork,
            },
            group: {
              root: groupRoot,
              service,
              network,
            },
            founder: uuid,
          },
          groupsAdded: [{ root: groupRoot, service, network }],
          root,
          correctNumber: 0,
        },
        {
          domain: "principal",
          service,
          network,
          action: "add-roles",
          root: uuid,
          payload: {
            roles: [
              {
                id: "GroupMember",
                subject: { root: groupRoot, domain: "group", service, network },
              },
              {
                id: "GroupAdmin",
                subject: { root: groupRoot, domain: "group", service, network },
              },
            ],
          },
        },
        {
          domain: "group",
          service,
          network,
          action: "add-admins",
          root: groupRoot,
          payload: { admins: [uuid] },
        },
        {
          domain: "group",
          service,
          network,
          action: "add-networks",
          root: groupRoot,
          payload: { networks: [network] },
        },
      ],
      response: {
        context: newContext,
        receipt: {
          principal: {
            root: uuid,
            service,
            network,
          },
          scene: {
            root,
            service,
            network,
          },
          group: {
            root: groupRoot,
            service,
            network,
          },
        },
      },
      tokens: _tokens,
    });
    expect(commandFnFake).to.have.been.calledWith({
      domain: "session",
      name: "upgrade",
      payload: {
        principal: {
          root: uuid,
          service,
          network,
        },
      },
    });
  });
  it("should return successfully if there's a context principal", async () => {
    const uuid = "some-uuid";
    const uuidFake = stub()
      .onFirstCall()
      .returns(groupRoot)
      .onSecondCall()
      .returns(uuid);
    replace(deps, "uuid", uuidFake);

    const token = "some-token";
    const commandFnFake = fake.returns({ body: { token } });

    const principalContext = {
      session: contextSession,
      principal: {
        root: principalRoot,
        service: principalService,
        network: principalNetwork,
      },
    };
    const result = await main({
      payload,
      context: principalContext,
      commandFn: commandFnFake,
      aggregateFn,
    });
    expect(result).to.deep.equal({
      events: [
        {
          action: "register",
          payload: {
            subject: {
              domain: subjectDomain,
              root: subjectRoot,
              service: subjectService,
              network: subjectNetwork,
            },
            group: {
              root: groupRoot,
              service,
              network,
            },
            founder: principalRoot,
          },
          groupsAdded: [{ root: groupRoot, service, network }],
          root,
          correctNumber: 0,
        },
        {
          domain: "principal",
          service: principalService,
          network: principalNetwork,
          action: "add-roles",
          root: principalRoot,
          payload: {
            roles: [
              {
                id: "GroupMember",
                subject: { root: groupRoot, domain: "group", service, network },
              },
              {
                id: "GroupAdmin",
                subject: { root: groupRoot, domain: "group", service, network },
              },
            ],
          },
        },
        {
          domain: "group",
          service,
          network,
          action: "add-admins",
          root: groupRoot,
          payload: { admins: [principalRoot] },
        },
        {
          domain: "group",
          service,
          network,
          action: "add-networks",
          root: groupRoot,
          payload: { networks: [network] },
        },
      ],
      response: {
        receipt: {
          group: {
            root: groupRoot,
            service,
            network,
          },
          scene: {
            root,
            service,
            network,
          },
        },
      },
    });
  });
  it("should give a subject the same scene root every time, shaped as a v4 uuid", async () => {
    replace(deps, "uuid", fake.returns(groupRoot));
    const sceneRoot = async (subject) =>
      (
        await main({
          payload: { subject },
          context: { principal: { root: principalRoot } },
          aggregateFn,
        })
      ).response.receipt.scene.root;
    expect(await sceneRoot(payload.subject)).to.equal(root);
    expect(root).to.match(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    for (const field of ["root", "domain", "service", "network"])
      expect(
        await sceneRoot({ ...payload.subject, [field]: "some-other" }),
      ).to.not.equal(root);
  });
  it("should answer the founder's retry with the scene that is there, and refuse anyone else", async () => {
    const group = { root: groupRoot, service, network };
    let groupEvents = 5;
    const existing = fake(async (_, { domain } = {}) =>
      domain == "group"
        ? groupEvents && { lastEventNumber: groupEvents - 1 }
        : { state: { group, founder: principalRoot } },
    );
    const ask = (context) => main({ payload, context, aggregateFn: existing });
    const founder = { principal: { root: principalRoot, service, network } };
    expect(await ask(founder)).to.deep.equal({
      response: { receipt: { scene: { root, service, network }, group } },
    });
    expect(existing).to.have.been.calledWith(root, { notFoundThrows: false });
    // While the group holds no more than its first entries, they and the
    // founder's role are written again, in case one was lost.
    for (groupEvents of [0, 1, 2])
      expect(
        (await ask(founder)).events.map((event) => event.action),
      ).to.deep.equal(["add-roles", "add-admins", "add-networks"]);
    groupEvents = 3;
    expect((await ask(founder)).events).to.be.undefined;
    for (const other of [{ principal: { root: "some-other" } }, {}])
      try {
        await ask(other);
        expect(2).to.equal(3);
      } catch (e) {
        expect(e.statusCode).to.equal(409);
      }
  });
  it("should refuse a subject whose name would pass a person's token off as a node's", async () => {
    for (const domain of ["key", "connection", "account"])
      try {
        await main({
          payload: { subject: { ...payload.subject, domain } },
          context,
          aggregateFn,
        });
        expect(2).to.equal(3);
      } catch (e) {
        expect(e.statusCode).to.equal(400);
      }
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const uuidFake = fake.throws(errorMessage);
    replace(deps, "uuid", uuidFake);
    try {
      await main({ payload, context: {}, aggregateFn });
      //shouldn't get called
      expect(2).to.equal(3);
    } catch (e) {
      expect(e.message).to.equal(errorMessage);
    }
  });
});
