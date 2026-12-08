import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";
import rerun from "@blossm/command-event/rerun.js";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const payload = { network: "some.payload-network" };
const session = {
  root: "some-context-session-root",
  service: "some-session-service",
  network: "some-session-network",
};
const context = { session, network: "some-context-network" };
const idempotency = "some-idempotency";
// Worked out from the session's root and the idempotency value, the same
// every time.
const root = "8f9551b7-8d81-4763-ab9c-971fe1b2fc10";
const aggregateFn = async () => undefined;

const service = "system";
const network = "some-network";
const node = { root, service, network };

const rule = "register.node.system";

process.env.NAME = "register";
process.env.DOMAIN = "node";
process.env.SERVICE = service;
process.env.NETWORK = network;

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });
  it("should write the node first, at a root worked out from the session and the idempotency value", async () => {
    const logEventsFn = fake.resolves();

    const { thenFn, ...result } = await main({
      payload,
      context,
      idempotency,
      aggregateFn,
      logEventsFn,
    });

    expect(thenFn).to.be.a("function");
    expect(logEventsFn).to.have.been.calledOnceWith([
      {
        action: "register",
        root,
        payload: { network: payload.network },
        correctNumber: 0,
      },
    ]);
    // The work for the stored event is run before the answer.
    expect(result).to.deep.equal({
      afterCommit: { rule, event: { root, number: 0 } },
      statusCode: 202,
    });
    // Nothing of the session or the value can be read in what is written.
    for (const part of [...Object.values(session), idempotency])
      expect(JSON.stringify(logEventsFn.firstCall.args)).to.not.include(part);
  });
  it("should give a session and a value the same node root every time, shaped as a v4 uuid", async () => {
    const nodeRoot = async (sent) =>
      (
        await main({
          payload,
          context,
          idempotency,
          aggregateFn,
          logEventsFn: async () => {},
          ...sent,
        })
      ).afterCommit.event.root;

    expect(await nodeRoot()).to.equal(root);
    expect(root).to.match(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    // The network asked for is no part of it.
    expect(await nodeRoot({ payload: { network: "some.other-network" } })).to.equal(
      root
    );
    expect(await nodeRoot({ idempotency: "some-other-idempotency" })).to.not.equal(
      root
    );
    expect(
      await nodeRoot({
        context: { session: { ...session, root: "some-other-session-root" } },
      })
    ).to.not.equal(root);
  });
  it("should pass on a refused number when no node is there, and any other failure", async () => {
    for (const statusCode of [412, 500]) {
      const failure = Object.assign(new Error("some-error"), { statusCode });
      expect(
        await thrownBy(() =>
          main({
            payload,
            context,
            idempotency,
            aggregateFn,
            logEventsFn: fake.rejects(failure),
          })
        )
      ).to.equal(failure);
    }
  });
  it("should refuse a request with no idempotency value, before anything is read or written", async () => {
    const aggregateFake = fake();
    const error = await thrownBy(() =>
      main({ payload, context, aggregateFn: aggregateFake })
    );
    expect(error.statusCode).to.equal(400);
    expect(aggregateFake).to.not.have.been.called;
  });

  // The command as the runtime runs it: @blossm/command-post for a request,
  // and @blossm/command-event for the saved `register` event, by the request
  // and by the event's notice alike.
  describe("run by the runtime", () => {
    const steps = ["scene-register", "complete"];
    const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };

    // The node store, which numbers each root's events and keeps a step once,
    // the scene and session commands as seams, and the order things happen
    // in. `fail` names what fails while it is set.
    const runtime = ({ push } = {}) => {
      const written = [];
      const kept = new Map();
      const scenes = new Map();
      const sceneCalls = [];
      const order = [];
      const signed = [];
      const fail = {};
      let pushed;

      // One transaction: every number is checked before anything is added.
      const write = (eventData) => {
        const counts = {};
        const count = (root) =>
          (counts[root] ??= written.filter((e) => e.headers.root == root).length);
        const stored = eventData.map(({ event, number }) => {
          const allotted = count(event.headers.root);
          if (number != undefined && number != allotted)
            throw Object.assign(new Error("Event number incorrect."), {
              statusCode: 412,
            });
          counts[event.headers.root]++;
          return {
            ...event,
            hash: `${event.headers.root} ${allotted}`,
            headers: { ...event.headers, number: allotted },
          };
        });
        written.push(...stored);
        return stored;
      };

      const none = () => () => undefined;
      const options = {
        mainFn: main,
        rules: [{ id: rule, action: "register", domain: "node", service }],
        readStepFn: async ({ operation, step }) =>
          kept.get(`${operation} ${step}`) || [],
        commitStepFn: async ({ domain, service, operation, step, eventData }) => {
          expect(`${service}.${domain}`).to.equal("system.node");
          if (fail.step == step) throw fail.error;
          const id = `${operation} ${step}`;
          if (kept.has(id)) return { outcome: "duplicate", events: kept.get(id) };
          kept.set(id, write(eventData));
          order.push(step);
          return { outcome: "committed", events: kept.get(id) };
        },
        // Every action's payload is merged into the node's state.
        aggregateFn: () => async (root) => {
          const events = written.filter((e) => e.headers.root == root);
          return events.length
            ? {
                lastEventNumber: events.length - 1,
                state: Object.assign({}, ...events.map((e) => e.payload)),
              }
            : undefined;
        },
        queryAggregatesFn: none,
        readFactFn: none,
        streamFactFn: none,
        countFn: none,
        // `scene.register` asked only to complete, which gives a subject one
        // scene and answers it again to the session it was registered from,
        // and `session.access`.
        commandFn: (set) => async (command) => {
          if (command.name == "register") {
            sceneCalls.push({ set, command });
            if (fail.step == "scene-register") throw fail.error;
            const { subject } = command.payload;
            if (!scenes.has(subject.root)) {
              const number = scenes.size + 1;
              scenes.set(subject.root, {
                scene: { root: `some-scene-root-${number}`, service: "core", network },
                group: { root: `some-group-root-${number}`, service: "core", network },
                principal: set.context.principal || {
                  root: `some-principal-root-${number}`,
                  service: "core",
                  network,
                },
              });
              order.push("scene-register");
            }
            // The scene is registered and its answer never arrives.
            if (fail.step == "scene-answer") throw fail.error;
            const { scene, group, principal } = scenes.get(subject.root);
            return {
              body: {
                receipt: {
                  scene,
                  group,
                  ...(!set.context.principal && { principal }),
                },
              },
            };
          }
          expect(command).to.include({
            name: "access",
            domain: "session",
            service: "core",
          });
          if (fail.step == "access") throw fail.error;
          order.push("access");
          signed.push({
            context: command.context,
            claims: command.claims ?? set.claims,
          });
          return {
            body: {
              context: command.context,
              _tokens: [{ type: "access", value: `signed-token-${signed.length}` }],
            },
          };
        },
        // The node's own store, written directly by a request.
        addFn: async ({ eventData }) => {
          const stored = write(eventData);
          order.push("register");
          // The store publishes the saved event, and its notice reaches the
          // command while the request is still at work.
          if (push) pushed = runEvent({ rule, event: stored[0] });
          return { body: { outcomes: ["committed"], events: stored } };
        },
        eventFn: async ({ root, number }) =>
          written.find(
            (e) => e.headers.root == root && e.headers.number == number
          ),
      };
      const runEvent = run(options);
      const request = async (
        sentContext = context,
        { idempotency: sent = idempotency, payload: sentPayload = payload } = {}
      ) => {
        const reply = {};
        const res = {
          set: () => res,
          status: (status) => ((reply.status = status), res),
          send: (body) => {
            order.push("answered");
            reply.body = body;
          },
        };
        await commandPost({ ...options, runEventFn: runEvent })(
          {
            body: {
              payload: sentPayload,
              context: sentContext,
              claims,
              headers: { ...(sent && { idempotency: sent }) },
            },
          },
          res
        );
        return reply;
      };
      const counts = async () => ({
        "system.node": written.length,
        scenes: scenes.size,
      });
      return {
        request,
        runEvent,
        options,
        order,
        signed,
        fail,
        written,
        kept,
        scenes,
        sceneCalls,
        counts,
        register: () => written[0],
        pushed: () => pushed,
      };
    };

    it("writes the node, then its scene and the completion, and only then signs and answers", async () => {
      const r = runtime();

      const reply = await r.request();

      expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);

      const register = r.register();
      expect(register.headers.root).to.equal(root);
      expect(register.headers.number).to.equal(0);
      expect(register.payload).to.deep.equal(payload);

      // The scene is of the node, registered as the session that asked, only
      // to complete, and sent the step's own key and never the caller's.
      const [{ set, command }] = r.sceneCalls;
      expect(command).to.deep.equal({
        name: "register",
        domain: "scene",
        service: "core",
        payload: { subject: { ...node, domain: "node" } },
        options: { completeOnly: true },
        step: "scene-register",
      });
      expect(set.context).to.deep.equal(context);
      expect(set.idempotency).to.match(/^[0-9a-f]{64}$/);

      const { scene, group, principal } = r.scenes.get(root);
      const [complete] = r.kept.get(`${register.hash} complete`);
      expect(complete.headers.root).to.equal(root);
      expect(complete.headers.action).to.equal("complete");
      expect(complete.headers.number).to.equal(1);
      expect(complete.payload).to.deep.equal({
        source: register.hash,
        node,
        scene,
        group,
        principal,
      });

      // The token is for the session as upgraded, with the caller's claims.
      expect(r.signed).to.deep.equal([
        { context: { ...context, principal }, claims },
      ]);
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({ node, scene, group, principal });
      expect(reply.body.context).to.deep.equal({ ...context, principal });
      expect(reply.body._tokens).to.deep.equal([
        { type: "access", value: "signed-token-1" },
      ]);

      // The value is in no payload and no root.
      for (const event of r.written)
        expect(
          JSON.stringify([event.payload, event.headers.root])
        ).to.not.include(idempotency);
    });
    it("leaves the session and its token alone when the caller has a principal", async () => {
      const r = runtime();
      const principal = { root: "some-principal-root", service: "core", network };

      const reply = await r.request({ ...context, principal });

      expect(r.order).to.deep.equal(["register", ...steps, "answered"]);
      const { scene, group } = r.scenes.get(root);
      expect(r.kept.get(`${r.register().hash} complete`)[0].payload).to.deep.equal({
        source: r.register().hash,
        node,
        scene,
        group,
      });
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({ node, scene, group });
      expect(reply.body.context).to.be.undefined;
      expect(reply.body._tokens).to.be.undefined;
    });
    for (const step of ["scene-register", "scene-answer", "complete", "access"]) {
      it(`answers nothing when ${step} fails, and the same value then gets the same node and its token`, async () => {
        const r = runtime();
        r.fail.step = step;
        r.fail.error = new Error("the service was not reached");

        const error = await thrownBy(() => r.request());

        // The node is written and nothing was answered.
        expect(error).to.equal(r.fail.error);
        expect(r.order).to.deep.equal([
          "register",
          ...{
            "scene-register": [],
            "scene-answer": ["scene-register"],
            complete: ["scene-register"],
            access: steps,
          }[step],
        ]);
        expect(r.signed).to.deep.equal([]);

        // The caller still holds the token that names no principal.
        r.fail.step = undefined;
        const reply = await r.request();

        // No second node or scene, each step once, and the token in this
        // response.
        const { scene, group, principal } = r.scenes.get(root);
        expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);
        expect(await r.counts()).to.deep.equal({ "system.node": 2, scenes: 1 });
        expect(reply.status).to.equal(202);
        expect(reply.body.receipt).to.deep.equal({ node, scene, group, principal });
        expect(reply.body.context).to.deep.equal({ ...context, principal });
        expect(reply.body._tokens[0].value).to.equal("signed-token-1");
      });
    }
    it("answers the same value with the same receipt again, and writes nothing more", async () => {
      const r = runtime();
      const first = await r.request();
      const before = await r.counts();

      // The caller's answer was lost, so it asks again as it did before.
      const again = await r.request();

      expect(again.status).to.equal(202);
      expect(again.body.receipt).to.deep.equal(first.body.receipt);
      expect(again.body.context).to.deep.equal(first.body.context);
      expect(again.body._tokens[0].value).to.equal("signed-token-2");
      expect(await r.counts()).to.deep.equal(before);
      // The scene was asked for once: a finished node is answered from its
      // stored completion.
      expect(r.sceneCalls).to.have.lengthOf(1);
    });
    it("registers another node for another value, and for another session with the same value", async () => {
      const r = runtime();
      const first = await r.request();

      const other = await r.request(context, {
        idempotency: "some-other-idempotency",
      });
      const stranger = await r.request({
        ...context,
        session: { ...session, root: "some-other-session-root" },
      });

      const roots = [first, other, stranger].map(
        (reply) => reply.body.receipt.node.root
      );
      expect(new Set(roots).size).to.equal(3);
      expect(await r.counts()).to.deep.equal({ "system.node": 6, scenes: 3 });
    });
    it("refuses the same value with another network, and writes and signs nothing for it", async () => {
      const r = runtime();
      await r.request();
      const before = await r.counts();

      const error = await thrownBy(() =>
        r.request(context, { payload: { network: "some.other-network" } })
      );

      expect(error.statusCode).to.equal(409);
      expect(error.message).to.not.include(idempotency);
      expect(await r.counts()).to.deep.equal(before);
      expect(r.signed).to.have.lengthOf(1);
    });
    it("registers one node when the same value is sent twice at the same moment, and answers both with it", async () => {
      const r = runtime();

      const replies = await Promise.all([r.request(), r.request()]);

      expect(replies.map((reply) => reply.status)).to.deep.equal([202, 202]);
      expect(replies[1].body.receipt).to.deep.equal(replies[0].body.receipt);
      expect(await r.counts()).to.deep.equal({ "system.node": 2, scenes: 1 });
    });
    it("refuses the one of two at the same moment that asks for another network", async () => {
      const r = runtime();

      const results = await Promise.allSettled([
        r.request(),
        r.request(context, { payload: { network: "some.other-network" } }),
      ]);

      expect(results.map((result) => result.status)).to.deep.equal([
        "fulfilled",
        "rejected",
      ]);
      expect(results[1].reason.statusCode).to.equal(409);
      expect(await r.counts()).to.deep.equal({ "system.node": 2, scenes: 1 });
    });
    it("refuses a request with no idempotency value, and writes nothing", async () => {
      const r = runtime();

      const error = await thrownBy(() => r.request(context, { idempotency: "" }));

      expect(error.statusCode).to.equal(400);
      expect(await r.counts()).to.deep.equal({ "system.node": 0, scenes: 0 });
    });
    it("finishes a pushed registration without signing, and the same value then gets its token", async () => {
      const r = runtime();
      r.fail.step = "scene-register";
      r.fail.error = new Error("the service was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;

      // The event's notice, with nobody waiting.
      const completion = await r.runEvent({ rule, event: r.register() });

      expect(r.order).to.deep.equal(["register", ...steps]);
      expect(completion.payload.source).to.equal(r.register().hash);
      expect(r.signed).to.deep.equal([]);

      const reply = await r.request();

      expect(reply.status).to.equal(202);
      expect(reply.body.receipt.node).to.deep.equal(node);
      expect(reply.body._tokens[0].value).to.equal("signed-token-1");
    });
    it("does the work once when the request and the notice run at the same moment", async () => {
      const r = runtime({ push: true });

      const reply = await r.request();
      const completion = await r.pushed();

      expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);
      expect(await r.counts()).to.deep.equal({ "system.node": 2, scenes: 1 });
      expect(completion).to.deep.equal(
        r.kept.get(`${r.register().hash} complete`)[0]
      );
      // Both sent the scene's step the same key, which is how the scene
      // command knows the second for the first.
      expect(
        new Set(r.sceneCalls.map(({ set }) => set.idempotency)).size
      ).to.equal(1);
      expect(reply.status).to.equal(202);
      // Only the request signed.
      expect(r.signed).to.have.lengthOf(1);
    });
    it("writes the same steps when the work is run again", async () => {
      const r = runtime();
      r.fail.step = "scene-register";
      r.fail.error = new Error("the service was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;

      await rerun({
        options: r.options,
        rule,
        event: r.register(),
        countsFn: r.counts,
      });

      expect(r.order).to.deep.equal(["register", ...steps]);
    });
  });
});
