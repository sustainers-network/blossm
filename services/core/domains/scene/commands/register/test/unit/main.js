import * as chai from "chai";
import sinonChai from "sinon-chai";
import { replace, restore, fake, stub } from "sinon";

import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";
import rerun from "@blossm/command-event/rerun.js";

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
  },
};
// Worked out from the subject, the same every time.
const root = "e2c66d1f-5bd8-41e9-992f-ad095db87efb";
const aggregateFn = async () => undefined;
const service = "core";
const network = "some-network";
const session = {
  root: "some-context-session-root",
  service: "some-session-service",
  network: "some-session-network",
};
const principalRoot = "some-principal-root";
const groupRoot = "some-group-root";

const context = { session };

const rule = "register.scene.core";

process.env.NAME = "register";
process.env.DOMAIN = "scene";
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
  it("should write the scene first, with everything its founding needs and a hash of the session", async () => {
    const uuid = "some-uuid";
    replace(
      deps,
      "uuid",
      stub().onFirstCall().returns(groupRoot).onSecondCall().returns(uuid)
    );

    const logEventsFn = fake.resolves();

    const { thenFn, ...result } = await main({
      payload,
      context: { ...context, network: "some-context-network" },
      aggregateFn,
      logEventsFn,
    });

    const [[{ payload: { initiator } }]] = logEventsFn.firstCall.args;
    expect(thenFn).to.be.a("function");
    expect(logEventsFn).to.have.been.calledOnceWith([
      {
        action: "register",
        payload: {
          subject: payload.subject,
          group: { root: groupRoot, service, network },
          principal: { root: uuid, service, network },
          foundingNetwork: "some-context-network",
          initiator,
        },
        groupsAdded: [{ root: groupRoot, service, network }],
        root,
        correctNumber: 0,
      },
    ]);
    // The work for the stored event is run before the answer.
    expect(result).to.deep.equal({
      afterCommit: { rule, event: { root, number: 0 } },
      statusCode: 202,
    });
    // A hash, which holds nothing of the session it was made from.
    expect(initiator).to.match(/^[0-9a-f]{64}$/);
    for (const part of Object.values(session))
      expect(initiator).to.not.include(part);
  });
  it("should give a subject the same scene root every time, shaped as a v4 uuid", async () => {
    replace(deps, "uuid", fake.returns(groupRoot));
    const sceneRoot = async (subject) =>
      (
        await main({
          payload: { subject },
          context: { principal: { root: principalRoot } },
          aggregateFn,
          logEventsFn: async () => {},
        })
      ).afterCommit.event.root;
    expect(await sceneRoot(payload.subject)).to.equal(root);
    expect(root).to.match(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    for (const field of ["root", "domain", "service", "network"])
      expect(
        await sceneRoot({ ...payload.subject, [field]: "some-other" })
      ).to.not.equal(root);
  });
  it("should refuse a subject whose name would pass a person's token off as a node's", async () => {
    for (const domain of ["key", "connection", "account", "origin"])
      expect(
        (
          await thrownBy(() =>
            main({
              payload: { subject: { ...payload.subject, domain } },
              context,
              aggregateFn,
            })
          )
        ).statusCode
      ).to.equal(400);
  });
  it("should refuse a caller with neither a principal nor a session, before anything is written", async () => {
    const aggregateFake = fake();
    const error = await thrownBy(() =>
      main({ payload, context: {}, aggregateFn: aggregateFake })
    );
    expect(error.statusCode).to.equal(403);
    expect(aggregateFake).to.not.have.been.called;
  });
  it("should pass on a refused number when no scene is there, and any other failure", async () => {
    replace(deps, "uuid", fake.returns(groupRoot));
    for (const statusCode of [412, 500]) {
      const failure = Object.assign(new Error("some-error"), { statusCode });
      expect(
        await thrownBy(() =>
          main({
            payload,
            context,
            aggregateFn,
            logEventsFn: fake.rejects(failure),
          })
        )
      ).to.equal(failure);
    }
  });
  it("should throw correctly", async () => {
    const errorMessage = "some-error";
    const uuidFake = fake.throws(errorMessage);
    replace(deps, "uuid", uuidFake);
    const error = await thrownBy(() => main({ payload, context, aggregateFn }));
    expect(error.message).to.equal(errorMessage);
  });

  // The command as the runtime runs it: @blossm/command-post for a request,
  // and @blossm/command-event for the saved `register` event, by the request
  // and by the event's notice alike.
  describe("run by the runtime", () => {
    const steps = [
      "group-foundation",
      "session-upgrade",
      "complete",
    ];
    const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };
    const scene = { root, service, network };

    // Stores that number each root's events and keep a step once, the session
    // commands as seams, and the order things happen in. `fail` names what
    // fails while it is set.
    const runtime = ({ push } = {}) => {
      const stores = new Map();
      const kept = new Map();
      const upgrades = new Map();
      const foundations = new Map();
      const order = [];
      const signed = [];
      const fail = {};
      let pushed;

      const events = (store) =>
        stores.get(store) || stores.set(store, []).get(store);

      // One transaction: every number is checked before anything is added.
      const write = (store, eventData) => {
        const counts = {};
        const count = (root) =>
          (counts[root] ??= events(store).filter(
            (e) => e.headers.root == root
          ).length);
        const stored = eventData.map(({ event, number }) => {
          const allotted = count(event.headers.root);
          if (number != undefined && number != allotted)
            throw Object.assign(new Error("Event number incorrect."), {
              statusCode: 412,
            });
          counts[event.headers.root]++;
          return {
            ...event,
            hash: `${store} ${event.headers.root} ${allotted}`,
            headers: { ...event.headers, number: allotted },
          };
        });
        events(store).push(...stored);
        return stored;
      };

      const none = () => () => undefined;
      const options = {
        mainFn: main,
        rules: [{ id: rule, action: "register", domain: "scene", service }],
        readStepFn: async ({ operation, step }) =>
          kept.get(`${operation} ${step}`) || [],
        commitStepFn: async ({ domain, service, operation, step, eventData }) => {
          if (fail.step == step) throw fail.error;
          const id = `${operation} ${step}`;
          if (kept.has(id)) return { outcome: "duplicate", events: kept.get(id) };
          kept.set(id, write(`${service}.${domain}`, eventData));
          order.push(step);
          return { outcome: "committed", events: kept.get(id) };
        },
        // The scene store, where every action's payload is merged.
        aggregateFn: () => async (root) => {
          const written = events("core.scene").filter(
            (e) => e.headers.root == root
          );
          return written.length
            ? {
                lastEventNumber: written.length - 1,
                state: Object.assign({}, ...written.map((e) => e.payload)),
              }
            : undefined;
        },
        queryAggregatesFn: none,
        readFactFn: none,
        streamFactFn: none,
        countFn: none,
        // The two session commands. The upgrade's store drops a second send
        // with the same idempotency value, which a step always sends.
        commandFn: (set) => async (command) => {
          // The command that owns who is in a group. It finds a group that
          // is as asked and writes nothing, so a second send changes nothing.
          if (command.name == "change-principals") {
            if (fail.step == "group-foundation") throw fail.error;
            if (!foundations.has(set.idempotency)) {
              foundations.set(set.idempotency, {
                domain: command.domain,
                root: command.root,
                options: command.options,
              });
              order.push("group-foundation");
            }
            return { statusCode: 202 };
          }
          if (command.name == "upgrade") {
            if (fail.step == "session-upgrade") throw fail.error;
            if (!upgrades.has(set.idempotency)) {
              upgrades.set(set.idempotency, command.payload);
              order.push("session-upgrade");
            }
            return { body: { context: { ...set.context, ...command.payload } } };
          }
          expect(command.name).to.equal("access");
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
        // The scene's own store, written directly by a request.
        addFn: async ({ domain, service, eventData }) => {
          const stored = write(`${service}.${domain}`, eventData);
          order.push("register");
          // The store publishes the saved event, and its notice reaches the
          // command while the request is still at work.
          if (push) pushed = runEvent({ rule, event: stored[0] });
          return { body: { outcomes: ["committed"], events: stored } };
        },
        eventFn: async ({ root, number }) =>
          events("core.scene").find(
            (e) => e.headers.root == root && e.headers.number == number
          ),
      };
      const runEvent = run(options);
      const request = async (context, { options: sent } = {}) => {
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
              payload,
              context,
              claims,
              headers: {},
              ...(sent && { options: sent }),
            },
          },
          res
        );
        return reply;
      };
      const register = () => events("core.scene")[0];
      const counts = async () =>
        Object.fromEntries([
          ...[...stores].map(([store, written]) => [store, written.length]),
          ["upgrades", upgrades.size],
          ["foundations", foundations.size],
        ]);
      return {
        request,
        runEvent,
        options,
        stores,
        order,
        signed,
        fail,
        events,
        kept,
        upgrades,
        foundations,
        register,
        counts,
        pushed: () => pushed,
      };
    };

    it("writes the scene, then the founding, the upgrade and the completion, and only then signs and answers", async () => {
      const r = runtime();

      const reply = await r.request(context);

      expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);

      const register = r.register();
      const { group, principal } = register.payload;
      expect(register.headers.number).to.equal(0);
      expect(register.groupsAdded).to.deep.equal([group]);

      // The group, its first admin and its network are the owner's to
      // write: one call, with exactly what the founder is to hold.
      expect([...r.foundations.values()]).to.deep.equal([
        {
          domain: "group",
          root: group.root,
          options: {
            operation: "set",
            network,
            principals: [{ ...principal, roles: ["GroupMember", "GroupAdmin"] }],
          },
        },
      ]);
      expect([...r.stores.keys()]).to.deep.equal(["core.scene"]);
      expect([...r.upgrades.values()]).to.deep.equal([{ principal }]);

      const [complete] = r.kept.get(`${register.hash} complete`);
      expect(complete.headers.root).to.equal(root);
      expect(complete.headers.action).to.equal("complete");
      expect(complete.headers.number).to.equal(1);
      expect(complete.payload).to.deep.equal({
        source: register.hash,
        scene,
        group,
        principal,
      });

      // The token is for the session as upgraded, with the caller's claims.
      expect(r.signed).to.deep.equal([
        { context: { ...context, principal }, claims },
      ]);
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({ scene, group, principal });
      expect(reply.body.context).to.deep.equal({ ...context, principal });
      expect(reply.body._tokens).to.deep.equal([
        { type: "access", value: "signed-token-1" },
      ]);
    });
    it("leaves the session and its token alone when the caller has a principal", async () => {
      const r = runtime();
      const founder = { root: principalRoot, service, network };

      const reply = await r.request({ ...context, principal: founder });

      expect(r.order).to.deep.equal([
        "register",
        "group-foundation",
        "complete",
        "answered",
      ]);
      expect(r.register().payload.principal).to.deep.equal(founder);
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({
        scene,
        group: r.register().payload.group,
      });
      expect(reply.body.context).to.be.undefined;
      expect(reply.body._tokens).to.be.undefined;
    });
    for (const step of [...steps, "access"]) {
      it(`answers nothing when ${step} fails, and the session that registered then gets the scene and its token`, async () => {
        const r = runtime();
        r.fail.step = step;
        r.fail.error = new Error("the store was not reached");

        const error = await thrownBy(() => r.request(context));

        // The scene is written and nothing was answered.
        expect(error).to.equal(r.fail.error);
        expect(r.order).to.deep.equal([
          "register",
          ...steps.slice(0, step == "access" ? steps.length : steps.indexOf(step)),
        ]);
        expect(r.signed).to.deep.equal([]);

        // The caller still holds the token that names no principal.
        r.fail.step = undefined;
        const reply = await r.request(context);

        // No second scene, each step once, and the token in this response.
        const { group, principal } = r.register().payload;
        expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);
        expect(r.events("core.scene")).to.have.lengthOf(2);
        expect(r.upgrades.size).to.equal(1);
        expect(reply.status).to.equal(202);
        expect(reply.body.receipt).to.deep.equal({ scene, group, principal });
        expect(reply.body.context).to.deep.equal({ ...context, principal });
        expect(reply.body._tokens[0].value).to.equal("signed-token-1");
      });
    }
    it("answers whoever registered the scene with the same receipt again, and writes nothing more", async () => {
      const r = runtime();
      const first = await r.request(context);
      const before = await r.counts();
      const { principal } = r.register().payload;

      // The session it was registered from, whose answer was lost.
      const again = await r.request(context);
      expect(again.status).to.equal(202);
      expect(again.body.receipt).to.deep.equal(first.body.receipt);
      expect(again.body.context).to.deep.equal({ ...context, principal });
      expect(again.body._tokens[0].value).to.equal("signed-token-2");

      // The founder, from any session: the receipt, and no token.
      const founder = await r.request({
        session: { ...session, root: "some-other-session-root" },
        principal,
      });
      expect(founder.status).to.equal(202);
      expect(founder.body.receipt).to.deep.equal({
        scene,
        group: first.body.receipt.group,
      });
      expect(founder.body._tokens).to.be.undefined;

      expect(await r.counts()).to.deep.equal(before);
      expect(r.signed).to.have.lengthOf(2);
    });
    it("refuses anyone else, and writes and signs nothing for them", async () => {
      const r = runtime();
      await r.request(context);
      const before = await r.counts();

      for (const other of [
        { session: { ...session, root: "some-other-session-root" } },
        { session: { ...session, network: "some-other-network" } },
        { principal: { root: "some-other-principal", service, network } },
      ])
        expect((await thrownBy(() => r.request(other))).statusCode).to.equal(409);

      expect(await r.counts()).to.deep.equal(before);
      expect(r.signed).to.have.lengthOf(1);
    });
    it("finishes a pushed registration without signing, and the session then gets its token", async () => {
      const r = runtime();
      r.fail.step = "group-foundation";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request(context));
      r.fail.step = undefined;

      // The event's notice, with nobody waiting.
      const completion = await r.runEvent({ rule, event: r.register() });

      expect(r.order).to.deep.equal(["register", ...steps]);
      expect(completion.payload.source).to.equal(r.register().hash);
      expect(r.signed).to.deep.equal([]);

      const reply = await r.request(context);

      expect(reply.status).to.equal(202);
      expect(reply.body._tokens[0].value).to.equal("signed-token-1");
    });
    it("does the work once when the request and the notice run at the same moment", async () => {
      const r = runtime({ push: true });

      const reply = await r.request(context);
      const completion = await r.pushed();

      expect(r.order).to.deep.equal(["register", ...steps, "access", "answered"]);
      expect(r.upgrades.size).to.equal(1);
      expect(completion).to.deep.equal(
        r.kept.get(`${r.register().hash} complete`)[0]
      );
      expect(reply.status).to.equal(202);
      // Only the request signed.
      expect(r.signed).to.have.lengthOf(1);
    });
    it("registers one of two from one session at the same moment, and answers both with it", async () => {
      const r = runtime();

      const replies = await Promise.all([r.request(context), r.request(context)]);

      expect(replies.map((reply) => reply.status)).to.deep.equal([202, 202]);
      expect(replies[1].body.receipt).to.deep.equal(replies[0].body.receipt);
      expect(
        r.events("core.scene").filter((e) => e.headers.action == "register")
      ).to.have.lengthOf(1);
      expect(r.order.filter((entry) => steps.includes(entry))).to.deep.equal(steps);
    });
    it("registers one of two from different sessions at the same moment, and refuses the other as it would later", async () => {
      const r = runtime();

      const results = await Promise.allSettled([
        r.request(context),
        r.request({ session: { ...session, root: "some-other-session-root" } }),
      ]);

      expect(results.map((result) => result.status).sort()).to.deep.equal([
        "fulfilled",
        "rejected",
      ]);
      const { reason } = results.find((result) => result.status == "rejected");
      expect(reason.statusCode).to.equal(409);
      expect(reason.message).to.equal("This subject already has a scene.");
      expect(
        r.events("core.scene").filter((e) => e.headers.action == "register")
      ).to.have.lengthOf(1);
    });
    it("signs nothing when asked only to complete, the first time and again", async () => {
      const r = runtime();
      const options = { completeOnly: true };

      const first = await r.request(context, { options });
      const again = await r.request(context, { options });

      const { group, principal } = r.register().payload;
      expect(r.order).to.deep.equal([
        "register",
        ...steps,
        "answered",
        "answered",
      ]);
      for (const reply of [first, again]) {
        expect(reply.status).to.equal(202);
        expect(reply.body.receipt).to.deep.equal({ scene, group, principal });
        expect(reply.body.context).to.be.undefined;
        expect(reply.body._tokens).to.be.undefined;
      }
      expect(r.signed).to.deep.equal([]);
    });
    it("writes the same steps when the work is run again", async () => {
      const r = runtime();
      r.fail.step = "group-foundation";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request(context));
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
