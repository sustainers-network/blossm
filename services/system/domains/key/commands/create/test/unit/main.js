import * as chai from "chai";
import chaiDateTime from "chai-datetime";
import sinonChai from "sinon-chai";
import { restore, replace, useFakeTimers, stub, fake } from "sinon";

import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(chaiDateTime);
chai.use(sinonChai);
const { expect } = chai;

let clock;
const now = new Date();

const principalRoot = "some-principal-root";

const service = "system";
const network = "some-network";

process.env.NAME = "create";
process.env.DOMAIN = "key";
process.env.SERVICE = service;
process.env.NETWORK = network;

const rule = "create.key.system";

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

// Everything an error carries, as a logger that prints all of it would see.
const everything = (error) =>
  JSON.stringify(
    Object.fromEntries(
      [...Object.getOwnPropertyNames(error), "name"].map((key) => [
        key,
        `${error[key]}`,
      ])
    )
  );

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

    const { thenFn, ...written } = result;
    expect(written).to.deep.equal({
      events: [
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
            roles: [roleRoot1, roleRoot2],
          },
          root: keyRoot,
          // Numbered, so the key is written before anything else happens.
          correctNumber: 0,
        },
      ],
      afterCommit: { rule, event: 0 },
    });
    // The secret is in nothing the command hands over to be written: only in
    // what `thenFn` answers, which the runtime calls after the work for the
    // stored event is complete.
    expect(JSON.stringify(written)).to.not.include(secret);
    expect(thenFn()).to.deep.equal({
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

  // The command as the runtime runs it: @blossm/command-post for a request,
  // and @blossm/command-event for the saved `create` event, by the request
  // and by the event's notice alike.
  describe("run by the runtime", () => {
    const secret = "some-secret-shown-once";
    const node = { root: "some-node-root", service, network: "some.node" };
    const group = { root: "some-group-root", service: "core", network };
    const context = { domain: "node", node, group };
    const payload = { name: "some-name", roles: ["NodeNetwork"] };

    // Stores that keep a step once, and the order things happen in.
    // `failStep` makes a named step's write fail while it answers true.
    const runtime = ({ failStep = () => false } = {}) => {
      replace(deps, "randomStringOfLength", fake.returns(secret));
      replace(deps, "hash", fake.resolves("some-hash"));
      const order = [];
      const sent = [];
      const steps = new Map();
      const memberships = new Map();
      const creates = [];
      const commitStepFn = fake(async ({ operation, step, eventData }) => {
        sent.push(eventData);
        if (failStep(step)) throw new Error("the store was not reached");
        const id = `${operation} ${step}`;
        if (!steps.has(id)) {
          order.push(step);
          steps.set(
            id,
            eventData.map(({ event }) => ({ ...event, hash: `${id} hash` }))
          );
        }
        return { events: steps.get(id) };
      });
      const none = () => () => undefined;
      const options = {
        mainFn: main,
        rules: [{ id: rule, action: "create", domain: "key", service }],
        readStepFn: async ({ operation, step }) =>
          steps.get(`${operation} ${step}`) || [],
        commitStepFn,
        aggregateFn: () => async () => ({
          state: { network: node.network, verified: "2020-01-01T00:00:00.000Z" },
        }),
        queryAggregatesFn: none,
        readFactFn: none,
        streamFactFn: none,
        countFn: none,
        // The command that owns who is in a group. It finds a key that is a
        // member and writes nothing, so a second send changes nothing.
        commandFn: (set) => async (command) => {
          if (failStep(command.step)) throw new Error("the group was not reached");
          if (!memberships.has(set.idempotency)) {
            order.push(command.step);
            memberships.set(set.idempotency, {
              domain: command.domain,
              service: command.service,
              name: command.name,
              root: command.root,
              options: command.options,
            });
          }
          return { statusCode: 202 };
        },
        // The key's own store, written directly and answering the stored event.
        addFn: async ({ eventData, async }) => {
          sent.push(eventData);
          const events = eventData.map(({ event, number }) => ({
            ...event,
            hash: `create-${creates.length}-hash`,
            headers: { ...event.headers, number },
          }));
          creates.push(...events);
          order.push(async ? "queued" : "create");
          return { body: { outcomes: ["committed"], events } };
        },
      };
      const runEvent = run(options);
      const request = async () => {
        const reply = {};
        const res = {
          set: () => res,
          status: (code) => ((reply.status = code), res),
          send: (body) => {
            order.push("answer");
            reply.body = body;
          },
        };
        await commandPost({ ...options, runEventFn: runEvent })(
          { body: { payload, context, headers: {} } },
          res
        );
        return reply;
      };
      // What every store was sent, as text.
      const stored = () => JSON.stringify([sent, creates, [...steps]]);
      return {
        request,
        runEvent,
        order,
        steps,
        memberships,
        creates,
        commitStepFn,
        stored,
      };
    };

    it("writes the key, then its principal, then answers the secret", async () => {
      const { request, order, steps, memberships, creates, stored } = runtime();

      const reply = await request();

      expect(order).to.deep.equal([
        "create",
        "principal-setup",
        "group-member",
        "complete",
        "answer",
      ]);
      const [create] = creates;
      const key = { root: create.headers.root, service, network };
      const { principal } = create.payload;
      expect(create.headers.number).to.equal(0);
      expect(reply.status).to.equal(202);
      expect(reply.body.root).to.equal(key.root);
      expect(reply.body.secret).to.equal(secret);
      expect(reply.body.receipt).to.deep.equal({ key });

      const setup = steps.get(`${create.hash} principal-setup`);
      expect(setup).to.have.lengthOf(2);
      for (const { headers } of setup) {
        expect(headers.root).to.equal(principal.root);
        expect(headers.domain).to.equal("principal");
        expect(headers.service).to.equal("core");
      }
      expect(setup[0].headers.action).to.equal("add-roles");
      expect(setup[0].payload).to.deep.equal({
        roles: [
          { id: "NodeNetwork", subject: { ...node, domain: "node" } },
        ],
      });
      // The key's place in the scene's group is the owner's to write, and no
      // role in a group is written here.
      expect([...memberships.values()]).to.deep.equal([
        {
          domain: "group",
          service: "core",
          name: "change-principals",
          root: group.root,
          options: {
            operation: "set",
            principals: [{ ...principal, roles: ["GroupMember"] }],
          },
        },
      ]);
      expect(setup[1].headers.action).to.equal("set-subject");
      expect(setup[1].payload).to.deep.equal({
        subject: { domain: "key", ...key },
      });

      const [complete] = steps.get(`${create.hash} complete`);
      expect(complete.headers.root).to.equal(key.root);
      expect(complete.headers.action).to.equal("complete");
      expect(complete.payload).to.deep.equal({
        source: create.hash,
        key,
        principal,
      });

      // The secret went to no store, in no event and no step.
      expect(stored()).to.not.include(secret);
    });
    it("numbers the completion after the create event", async () => {
      const { request, commitStepFn } = runtime();

      await request();

      const { domain, service: store, step, eventData } =
        commitStepFn.secondCall.args[0];
      expect({ domain, store, step }).to.deep.equal({
        domain: "key",
        store: service,
        step: "complete",
      });
      expect(eventData[0].number).to.equal(1);
    });
    it("answers no secret when the principal's setup fails, and the notice finishes it once", async () => {
      let failing = true;
      const { request, runEvent, order, steps, creates, stored } = runtime({
        failStep: (step) => failing && step == "principal-setup",
      });

      const error = await thrownBy(request);

      // The key is written and nothing was answered.
      expect(error.message).to.equal("the store was not reached");
      expect(everything(error)).to.not.include(secret);
      expect(order).to.deep.equal(["create"]);

      // The event's notice, pushed until the work is done.
      failing = false;
      const [create] = creates;
      const first = await runEvent({ rule, event: create });
      const [second, third] = await Promise.all([
        runEvent({ rule, event: create }),
        runEvent({ rule, event: create }),
      ]);

      expect(order).to.deep.equal([
        "create",
        "principal-setup",
        "group-member",
        "complete",
      ]);
      expect(second).to.deep.equal(first);
      expect(third).to.deep.equal(first);
      expect(steps.size).to.equal(2);
      // The key and its roles are finished, and its secret is gone: neither
      // the completion nor any store holds it.
      expect(JSON.stringify(first)).to.not.include(secret);
      expect(stored()).to.not.include(secret);
    });
    it("picks up after a completion that was not stored without setting the principal up again", async () => {
      let failing = true;
      const { request, runEvent, order, creates, commitStepFn } = runtime({
        failStep: (step) => failing && step == "complete",
      });

      await thrownBy(request);
      expect(order).to.deep.equal(["create", "principal-setup", "group-member"]);

      failing = false;
      const completion = await runEvent({ rule, event: creates[0] });

      // The step is asked for again with the same events, and its store keeps
      // the ones it has.
      expect(order).to.deep.equal([
        "create",
        "principal-setup",
        "group-member",
        "complete",
      ]);
      const content = ({ args: [{ step, eventData }] }) => ({
        step,
        events: eventData.map(({ event: { headers, payload } }) => ({
          root: headers.root,
          action: headers.action,
          payload,
        })),
      });
      expect(content(commitStepFn.getCall(2))).to.deep.equal(
        content(commitStepFn.getCall(0))
      );
      expect(completion.payload.source).to.equal(creates[0].hash);
    });
    it("never shows a secret again after its answer was lost: asking again makes another key", async () => {
      const { request, runEvent, creates, order } = runtime();

      // Answered, and the answer never reached the caller.
      const lost = await request();
      // The notice of that key's event finds the work done and holds no
      // secret.
      const completion = await runEvent({ rule, event: creates[0] });
      expect(JSON.stringify(completion)).to.not.include(secret);
      expect(JSON.stringify(creates[0])).to.not.include(secret);

      const again = await request();

      // A new key with its own principal. The first stays, usable by nobody.
      expect(again.body.root).to.not.equal(lost.body.root);
      expect(creates[1].payload.principal.root).to.not.equal(
        creates[0].payload.principal.root
      );
      expect(order.filter((entry) => entry == "create")).to.have.lengthOf(2);
    });
  });
});
