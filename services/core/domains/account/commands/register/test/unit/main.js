import * as chai from "chai";
import sinonChai from "sinon-chai";
import { replace, restore, fake, stub, useFakeTimers } from "sinon";
import { compare } from "@blossm/crypt";

import commandPost from "@blossm/command-post";
import { run } from "@blossm/command-event";
import rerun from "@blossm/command-event/rerun.js";

import main from "../../main.js";
import normalize from "../../normalize.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const username = "some_user-1";
const password = "some-password";
const payload = { username, password };
// Worked out from the username, the same every time.
const root = "f5e0a36b-8f13-4de5-b6e8-764ba8af93c5";
const service = "core";
const network = "some-network";
const session = {
  root: "some-context-session-root",
  service: "some-session-service",
  network: "some-session-network",
};
const context = { session, network: "some-context-network" };
const account = { root, service, network };

const rule = "register-username.account.core";

process.env.NAME = "register";
process.env.DOMAIN = "account";
process.env.SERVICE = service;
process.env.NETWORK = network;

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const generateRootFn = () => "some-request-id";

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
  it("should write the account first, with the password only as its hash and a hash of the session", async () => {
    const principalRoot = "some-principal-root";
    replace(deps, "uuid", fake.returns(principalRoot));

    const logEventsFn = fake.resolves();

    const { thenFn, ...result } = await main({
      payload,
      context,
      aggregateFn: async () => undefined,
      logEventsFn,
      generateRootFn,
    });

    // First the count of who asked, which holds a time and an id.
    const [[count]] = logEventsFn.firstCall.args;
    expect(count).to.deep.equal({
      root: count.root,
      action: "request",
      correctNumber: 0,
      payload: { requested: count.payload.requested, requestId: "some-request-id" },
    });
    expect(count.root).to.match(uuid);
    expect(new Date(count.payload.requested).getTime()).to.be.closeTo(
      Date.now(),
      5000
    );

    const [written] = logEventsFn.secondCall.args;
    const [{ payload: { password: hash, initiator } }, claim] = written;
    expect(thenFn).to.be.a("function");
    // Then the account and the session's claim on it, in one write to one
    // store.
    expect(logEventsFn).to.have.been.calledTwice;
    expect(written).to.deep.equal([
      {
        action: "register-username",
        root,
        payload: {
          username,
          password: hash,
          account,
          principal: { root: principalRoot, service, network },
          initiator,
        },
        correctNumber: 0,
      },
      {
        action: "claim-session",
        root: claim.root,
        payload: { account },
        correctNumber: 0,
      },
    ]);
    expect(new Set([root, claim.root, count.root]).size).to.equal(3);
    expect(claim.root).to.match(uuid);
    // The work for the stored event is run before the answer.
    expect(result).to.deep.equal({
      afterCommit: { rule, event: { root, number: 0 } },
      statusCode: 202,
    });
    expect(await compare(password, hash)).to.be.true;
    expect(JSON.stringify(written)).to.not.include(password);
    // A hash, which holds nothing of the session it was made from.
    expect(initiator).to.match(/^[0-9a-f]{64}$/);
    for (const part of Object.values(session))
      expect(JSON.stringify(written)).to.not.include(part);
  });
  it("should give a username the same account root every time, shaped as a v4 uuid", async () => {
    replace(deps, "hash", fake.resolves("some-hash"));
    const accountRoot = async (sent, sentContext = context) =>
      (
        await main({
          payload: { username: sent, password },
          context: sentContext,
          aggregateFn: async () => undefined,
          logEventsFn: async () => {},
          generateRootFn,
        })
      ).afterCommit.event.root;

    expect(await accountRoot(username)).to.equal(root);
    expect(root).to.match(uuid);
    // Whoever asks, from whichever session.
    expect(
      await accountRoot(username, {
        session: { ...session, root: "some-other-session-root" },
      })
    ).to.equal(root);
    expect(await accountRoot("some_user-2")).to.not.equal(root);
  });
  it("should give a session the same claim root for every username, and another session another", async () => {
    replace(deps, "hash", fake.resolves("some-hash"));
    const claimRoot = async (sent, sentContext = context) => {
      const logEventsFn = fake.resolves();
      await main({
        payload: { username: sent, password },
        context: sentContext,
        aggregateFn: async () => undefined,
        logEventsFn,
        generateRootFn,
      });
      return logEventsFn.secondCall.args[0][1].root;
    };

    const claim = await claimRoot(username);
    expect(await claimRoot("some_user-2")).to.equal(claim);
    for (const field of ["root", "service", "network"])
      expect(
        await claimRoot(username, {
          session: { ...session, [field]: "some-other" },
        })
      ).to.not.equal(claim);
  });
  it("should lowercase the username and leave the password as it is", () => {
    expect(
      normalize({ username: "Some_USER-1", password: "Some-Password", some: "other" })
    ).to.deep.equal({ username, password: "Some-Password" });
  });
  it("should take a username of 5 to 30 letters, digits, - and _ that starts with a letter or digit", async () => {
    replace(deps, "hash", fake.resolves("some-hash"));
    const logEventsFn = fake.resolves();
    const register = (sent) =>
      main({
        payload: { username: sent, password },
        context,
        aggregateFn: async () => undefined,
        logEventsFn,
        generateRootFn,
      });

    for (const ok of [
      "abcde",
      "12345",
      "a-b_c",
      "0____",
      "a----",
      "a".repeat(30),
      // Reserved names are refused whole, and only whole.
      "admin1",
      "systems",
    ]) {
      await register(ok);
      expect(logEventsFn.lastCall.args[0][0].payload.username).to.equal(ok);
    }

    for (const bad of [
      "",
      "abcd",
      "a".repeat(31),
      "-abcd",
      "_abcd",
      "ab@cd",
      "ab.cd",
      "ab cd",
      "ab+cd",
      "ab/cd",
      "abcd!",
      "abcdé",
      "abcde\n",
      // normalize.js lowercases before the handler sees it.
      "Abcde",
    ]) {
      const error = await thrownBy(() => register(bad));
      expect(error.statusCode, JSON.stringify(bad)).to.equal(409);
      expect(error.toJSON().info.reason).to.equal("username-invalid");
      if (bad) expect(error.message).to.not.include(bad);
    }
  });
  it("should refuse a reserved username as it does one that is taken, before anything is read", async () => {
    const aggregateFake = fake();
    for (const name of [
      "admin",
      "administrator",
      "authenticator",
      "blossm",
      "security",
      "support",
      "system",
    ]) {
      const error = await thrownBy(() =>
        main({
          payload: { username: name, password },
          context,
          aggregateFn: aggregateFake,
        })
      );
      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info.reason).to.equal("username-unavailable");
      expect(error.message).to.not.include(name);
    }
    expect(aggregateFake).to.not.have.been.called;
  });
  it("should take a password of at least 10 characters and at most 72 bytes", async () => {
    const hashFake = fake.resolves("some-hash");
    replace(deps, "hash", hashFake);
    const aggregateFake = fake();
    const logEventsFn = fake.resolves();
    const register = (sent) =>
      main({
        payload: { username, password: sent },
        context,
        aggregateFn: aggregateFake,
        logEventsFn,
        generateRootFn,
      });

    for (const ok of [
      "a".repeat(10),
      "a".repeat(72),
      // 10 characters of 4 bytes each.
      "😀".repeat(10),
      // 18 characters, 72 bytes.
      "😀".repeat(18),
      " ".repeat(10),
    ])
      await register(ok);
    // A count and a claim for each.
    expect(logEventsFn).to.have.callCount(10);
    // Hashed as it was sent.
    expect(hashFake.lastCall.args).to.deep.equal([" ".repeat(10)]);

    aggregateFake.resetHistory();
    hashFake.resetHistory();
    logEventsFn.resetHistory();
    for (const bad of [
      "",
      "a".repeat(9),
      "a".repeat(73),
      // 9 characters, though 36 bytes and 18 UTF-16 units.
      "😀".repeat(9),
      // 19 characters, 76 bytes.
      "😀".repeat(19),
      // 37 characters, 74 bytes.
      "é".repeat(37),
    ]) {
      const error = await thrownBy(() => register(bad));
      expect(error.statusCode, JSON.stringify(bad)).to.equal(400);
      expect(error.toJSON().info.reason).to.equal("password_length");
      if (bad) expect(error.message).to.not.include(bad);
    }
    // Refused before anything is read, hashed or written.
    expect(aggregateFake).to.not.have.been.called;
    expect(hashFake).to.not.have.been.called;
    expect(logEventsFn).to.not.have.been.called;
  });
  it("should pass on a refused number when no account is there, and any other failure", async () => {
    replace(deps, "hash", fake.resolves("some-hash"));
    for (const statusCode of [412, 500]) {
      const failure = Object.assign(new Error("some-error"), { statusCode });
      expect(
        await thrownBy(() =>
          main({
            payload,
            context,
            aggregateFn: async () => undefined,
            // The count is written, and the account is not.
            logEventsFn: stub().onSecondCall().rejects(failure),
            generateRootFn,
          })
        )
      ).to.equal(failure);
    }
  });

  // The command as the runtime runs it: @blossm/command-post for a request,
  // and @blossm/command-event for the saved `register-username` event, by the
  // request and by the event's notice alike.
  describe("run by the runtime", () => {
    const steps = ["principal-setup", "session-upgrade", "complete"];
    const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };

    // Stores that number each root's events and keep a step once, the session
    // commands as seams, and the order things happen in. `fail` names what
    // fails while it is set, `ended` holds the sessions that have ended, and
    // `taken` those that were given another account.
    const runtime = ({ push } = {}) => {
      const stores = new Map();
      const kept = new Map();
      const upgrades = new Map();
      const ended = new Set();
      const taken = new Set();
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

      const terminated = () =>
        Object.assign(new Error("This session is terminated."), {
          statusCode: 400,
          publicInfo: { reason: "session-terminated" },
        });

      const none = () => () => undefined;
      const options = {
        mainFn: main,
        normalizeFn: normalize,
        rules: [
          { id: rule, action: "register-username", domain: "account", service },
        ],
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
        // The account store, or the principal store when it is named. Every
        // action's payload is merged into the state, and a count keeps the
        // times of its last five requests, as the store's handlers do.
        aggregateFn:
          () =>
          async (root, { domain = "account", notFoundThrows = true } = {}) => {
            const written = events(`core.${domain}`).filter(
              (e) => e.headers.root == root
            );
            if (!written.length) {
              if (!notFoundThrows) return;
              throw Object.assign(new Error("Not found."), { statusCode: 404 });
            }
            return {
              lastEventNumber: written.length - 1,
              state: {
                ...Object.assign({}, ...written.map((e) => e.payload)),
                requests: written
                  .filter((e) => e.headers.action == "request")
                  .map((e) => e.payload.requested)
                  .slice(-5),
              },
            };
          },
        queryAggregatesFn: none,
        readFactFn: none,
        streamFactFn: none,
        countFn: none,
        // The two session commands, each of which refuses a session that has
        // ended. The upgrade's store drops a second send with the same
        // idempotency value, which a step always sends.
        commandFn: (set) => async (command) => {
          expect(command.domain).to.equal("session");
          if (command.name == "upgrade") {
            if (fail.step == "session-upgrade") throw fail.error;
            if (taken.has(set.context.session.root))
              throw Object.assign(
                new Error("This session already has an account."),
                { statusCode: 409, publicInfo: { reason: "session-has-account" } }
              );
            if (ended.has(set.context.session.root)) throw terminated();
            if (!upgrades.has(set.idempotency)) {
              upgrades.set(set.idempotency, command.payload);
              order.push("session-upgrade");
            }
            return { body: { context: { ...set.context, ...command.payload } } };
          }
          expect(command.name).to.equal("access");
          if (fail.step == "access") throw fail.error;
          if (ended.has(command.context.session.root)) throw terminated();
          if (taken.has(command.context.session.root))
            throw Object.assign(new Error("This context isn't the session's."), {
              statusCode: 403,
            });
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
        // The account's own store, written directly by a request.
        addFn: async ({ domain, service, eventData }) => {
          const stored = write(`${service}.${domain}`, eventData);
          const source = stored.find(
            (e) => e.headers.action == "register-username"
          );
          if (source) order.push("register-username");
          // The store publishes the saved event, and its notice reaches the
          // command while the request is still at work.
          if (source && push) pushed = runEvent({ rule, event: source });
          return { body: { outcomes: stored.map(() => "committed") } };
        },
        eventFn: async ({ root, number }) =>
          events("core.account").find(
            (e) => e.headers.root == root && e.headers.number == number
          ),
      };
      const runEvent = run(options);
      const request = async (
        sentContext = context,
        sentPayload = payload,
        { ip, options: sentOptions } = {}
      ) => {
        const reply = {};
        const res = {
          set: () => res,
          status: (status) => ((reply.status = status), res),
          send: (body) => {
            order.push("answered");
            reply.body = body;
          },
          sendStatus: (status) => (reply.status = status),
        };
        await commandPost({ ...options, runEventFn: runEvent })(
          {
            body: {
              payload: sentPayload,
              context: sentContext,
              claims,
              headers: {},
              ...(sentOptions && { options: sentOptions }),
              // The caller's address, as a gateway passes it on.
              ...(ip && { tx: { ip } }),
            },
          },
          res
        );
        return reply;
      };
      const register = () =>
        events("core.account").find(
          (e) => e.headers.action == "register-username"
        );
      const accounts = () =>
        events("core.account").filter((e) => e.headers.root == root);
      const counts = async () =>
        Object.fromEntries([
          ...[...stores].map(([store, written]) => [store, written.length]),
          ["upgrades", upgrades.size],
        ]);
      return {
        request,
        runEvent,
        options,
        order,
        signed,
        fail,
        ended,
        taken,
        events,
        kept,
        upgrades,
        register,
        accounts,
        requests: () =>
          events("core.account").filter((e) => e.headers.action == "request"),
        counts,
        pushed: () => pushed,
      };
    };

    const other = { ...context, session: { ...session, root: "some-other-session-root" } };

    it("writes the account, then its principal, the upgrade and the completion, and only then signs and answers", async () => {
      const r = runtime();

      // Sent in capitals, as someone might type it.
      const reply = await r.request(context, { username: "Some_USER-1", password });

      expect(r.order).to.deep.equal([
        "register-username",
        ...steps,
        "access",
        "answered",
      ]);

      const register = r.register();
      const { principal } = register.payload;
      expect(register.headers.root).to.equal(root);
      expect(register.headers.number).to.equal(0);
      expect(register.payload.username).to.equal(username);
      expect(register.payload.account).to.deep.equal(account);
      expect(principal.root).to.be.a("string");

      // The role and the subject are one step, and so one transaction.
      const subject = { ...account, domain: "account" };
      expect(
        r.kept
          .get(`${register.hash} principal-setup`)
          .map((e) => [e.headers.root, e.headers.domain, e.headers.action, e.payload])
      ).to.deep.equal([
        [
          principal.root,
          "principal",
          "add-roles",
          { roles: [{ id: "AccountAdmin", subject }] },
        ],
        [principal.root, "principal", "set-subject", { subject }],
      ]);
      expect([...r.upgrades.values()]).to.deep.equal([{ account, principal }]);

      const [complete] = r.kept.get(`${register.hash} complete`);
      expect(complete.headers.root).to.equal(root);
      expect(complete.headers.action).to.equal("complete");
      expect(complete.headers.number).to.equal(1);
      expect(complete.payload).to.deep.equal({
        source: register.hash,
        outcome: "registered",
        account,
        principal,
      });

      // The token is for the session as upgraded, with the caller's claims.
      const upgraded = { ...context, account, principal };
      expect(r.signed).to.deep.equal([{ context: upgraded, claims }]);
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({ account, principal });
      expect(reply.body.context).to.deep.equal(upgraded);
      expect(reply.body._tokens).to.deep.equal([
        { type: "access", value: "signed-token-1" },
      ]);

      // The password is in no event, step or answer, only its hash in the
      // account's first event.
      const everything = JSON.stringify([
        [...r.kept.values()],
        ...["core.account", "core.principal"].map((store) => r.events(store)),
        reply,
      ]);
      expect(everything).to.not.include(password);
      expect(everything.split(register.payload.password)).to.have.lengthOf(2);
    });
    it("keeps the principal of a session that has one with no subject", async () => {
      const r = runtime();
      const principal = { root: "some-principal-root", service, network };
      r.events("core.principal").push({
        headers: { root: principal.root },
        payload: { roles: [] },
      });

      const reply = await r.request({ ...context, principal });

      expect(r.register().payload.principal).to.deep.equal(principal);
      expect(reply.status).to.equal(202);
      expect(reply.body.receipt).to.deep.equal({ account, principal });
    });
    it("refuses a session whose principal is already an account's, and writes nothing", async () => {
      const r = runtime();
      const principal = { root: "some-principal-root", service, network };
      r.events("core.principal").push({
        headers: { root: principal.root },
        payload: { subject: { root: "some-account-root", domain: "account" } },
      });

      const error = await thrownBy(() => r.request({ ...context, principal }));

      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info.reason).to.equal("session-has-account");
      expect(r.events("core.account")).to.deep.equal([]);
    });
    it("refuses a second username to a session that made an account, whatever its token says, and keeps nothing of it", async () => {
      const r = runtime();
      await r.request();
      const before = await r.counts();
      const hashFake = fake.resolves("some-hash");
      replace(deps, "hash", hashFake);

      // The token it had before, which names no account and no principal.
      const error = await thrownBy(() =>
        r.request(context, { username: "some_user-2", password })
      );

      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info.reason).to.equal("session-has-account");
      expect(error.message).to.not.include("some_user-2");
      expect(hashFake).to.not.have.been.called;
      expect(await r.counts()).to.deep.equal(before);
      // The username it asked for is still free.
      expect((await r.request(other, { username: "some_user-2", password })).status)
        .to.equal(202);
    });
    it("gives one account to a session that asks for two usernames at the same moment, and keeps nothing of the other", async () => {
      const r = runtime();

      const results = await Promise.allSettled([
        r.request(),
        r.request(context, { username: "some_user-2", password }),
      ]);

      expect(results.map((result) => result.status).sort()).to.deep.equal([
        "fulfilled",
        "rejected",
      ]);
      const { reason } = results.find((result) => result.status == "rejected");
      expect(reason.statusCode).to.equal(409);
      expect(reason.toJSON().info.reason).to.equal("session-has-account");
      // One account and one claim: both events of the loser were refused
      // together.
      expect(
        r
          .events("core.account")
          .map((e) => e.headers.action)
          .filter((action) => action != "request")
      ).to.deep.equal(["register-username", "claim-session", "complete"]);
      expect(r.upgrades.size).to.equal(1);
    });
    for (const step of [...steps, "access"]) {
      it(`answers nothing when ${step} fails, and the session that registered then gets the account and its token`, async () => {
        const r = runtime();
        r.fail.step = step;
        r.fail.error = new Error("the store was not reached");

        const error = await thrownBy(() => r.request());

        // The account is written and nothing was answered.
        expect(error).to.equal(r.fail.error);
        expect(r.order).to.deep.equal([
          "register-username",
          ...steps.slice(0, step == "access" ? steps.length : steps.indexOf(step)),
        ]);
        expect(r.signed).to.deep.equal([]);

        // Nobody else gets the username in the meantime.
        expect((await thrownBy(() => r.request(other))).statusCode).to.equal(409);

        // The caller still holds the token that names no account.
        r.fail.step = undefined;
        const reply = await r.request();

        // No second account, each step once, and the token in this response.
        const { principal } = r.register().payload;
        expect(r.order).to.deep.equal([
          "register-username",
          ...steps,
          "access",
          "answered",
        ]);
        expect(r.accounts()).to.have.lengthOf(2);
        expect(r.upgrades.size).to.equal(1);
        expect(reply.status).to.equal(202);
        expect(reply.body.receipt).to.deep.equal({ account, principal });
        expect(reply.body.context).to.deep.equal({ ...context, account, principal });
        expect(reply.body._tokens[0].value).to.equal("signed-token-1");
      });
    }
    it("answers the session that registered with the same receipt again, whatever password it sends, and writes nothing more", async () => {
      const r = runtime();
      const first = await r.request();
      const before = await r.counts();

      // The caller's answer was lost, so it asks again.
      const again = await r.request();
      const mistyped = await r.request(context, {
        username,
        password: "some-other-password",
      });

      for (const [index, reply] of [again, mistyped].entries()) {
        expect(reply.status).to.equal(202);
        expect(reply.body.receipt).to.deep.equal(first.body.receipt);
        expect(reply.body.context).to.deep.equal(first.body.context);
        expect(reply.body._tokens[0].value).to.equal(`signed-token-${index + 2}`);
      }
      expect(await r.counts()).to.deep.equal(before);
    });
    it("tells anyone else the username is taken, in any case, and writes and signs nothing for them", async () => {
      const r = runtime();
      await r.request();
      const before = await r.counts();

      for (const [sentContext, sent] of [
        [other, username],
        [other, "SOME_USER-1"],
        [{ ...context, session: { ...session, network: "some-other-network" } }, username],
      ]) {
        const error = await thrownBy(() =>
          r.request(sentContext, { username: sent, password })
        );
        expect(error.statusCode).to.equal(409);
        expect(error.toJSON().info.reason).to.equal("username-unavailable");
        expect(error.message.toLowerCase()).to.not.include(username);
      }

      expect(await r.counts()).to.deep.equal(before);
      expect(r.signed).to.have.lengthOf(1);
    });
    it("registers one of two from one session at the same moment, and answers both with it", async () => {
      const r = runtime();

      const replies = await Promise.all([r.request(), r.request()]);

      expect(replies.map((reply) => reply.status)).to.deep.equal([202, 202]);
      expect(replies[1].body.receipt).to.deep.equal(replies[0].body.receipt);
      expect(r.accounts().map((e) => e.headers.action)).to.deep.equal([
        "register-username",
        "complete",
      ]);
      expect(r.order.filter((entry) => steps.includes(entry))).to.deep.equal(steps);
    });
    it("registers one of two sessions that ask for a username at the same moment, and tells the other it is taken", async () => {
      const r = runtime();

      const results = await Promise.allSettled([r.request(), r.request(other)]);

      expect(results.map((result) => result.status).sort()).to.deep.equal([
        "fulfilled",
        "rejected",
      ]);
      const { reason } = results.find((result) => result.status == "rejected");
      expect(reason.statusCode).to.equal(409);
      expect(reason.toJSON().info.reason).to.equal("username-unavailable");
      expect(r.accounts().map((e) => e.headers.action)).to.deep.equal([
        "register-username",
        "complete",
      ]);
    });
    describe("the limit on registrations from one address", () => {
      const ip = "203.0.113.7";
      // Another session and username each time: a session makes one account.
      const ask = (r, number, from) =>
        r.request(
          { ...context, session: { ...session, root: `some-session-root-${number}` } },
          { username: `some_user-${number}`, password },
          { ip: from }
        );

      it("counts each registration before hashing, and refuses the sixth in 15 minutes with nothing hashed or claimed", async () => {
        const clock = useFakeTimers({ now: 1e12, toFake: ["Date"] });
        const hashFake = fake.resolves("some-hash");
        replace(deps, "hash", hashFake);
        const r = runtime();

        for (let number = 1; number <= 5; number++) {
          expect((await ask(r, number, ip)).status).to.equal(202);
          clock.tick(60 * 1000);
        }
        // Each was counted before its password was hashed.
        expect(r.requests()).to.have.lengthOf(5);
        const before = await r.counts();
        hashFake.resetHistory();

        const error = await thrownBy(() => ask(r, 6, ip));

        expect(error.statusCode).to.equal(409);
        expect(error.toJSON().info.reason).to.equal("requests");
        expect(hashFake).to.not.have.been.called;
        expect(await r.counts()).to.deep.equal(before);

        // The session that registered is still answered, and a taken or
        // malformed username still told so: none of that is counted.
        expect((await ask(r, 1, ip)).status).to.equal(202);
        expect(
          (await thrownBy(() => r.request(other, { username: "some_user-1", password }, { ip })))
            .toJSON().info.reason
        ).to.equal("username-unavailable");
        expect(await r.counts()).to.deep.equal(before);

        // Another address is not held back by this one.
        expect((await ask(r, 7, "203.0.113.8")).status).to.equal(202);

        // The first of the five is 15 minutes old a moment before this, and
        // the second is not yet.
        clock.tick(10 * 60 * 1000 - 1);
        expect((await thrownBy(() => ask(r, 6, ip))).statusCode).to.equal(409);
        clock.tick(1);
        expect((await ask(r, 6, ip)).status).to.equal(202);
        expect((await thrownBy(() => ask(r, 8, ip))).statusCode).to.equal(409);
      });
      it("holds the addresses of one IPv6 /64 to one count, and requests with no usable address to another", async () => {
        replace(deps, "hash", fake.resolves("some-hash"));
        const r = runtime();
        const addresses = [
          "2001:db8:1:2::1",
          "2001:db8:1:2:ffff:0:0:9",
          "2001:db8:1:3::1",
          "::1",
          "203.0.113.7",
          "not-an-address",
          "203.0.113.7, 198.51.100.1",
          undefined,
        ];
        for (const [number, from] of addresses.entries())
          expect((await ask(r, number, from)).status).to.equal(202);

        const roots = r.requests().map((e) => e.headers.root);
        expect(roots[1]).to.equal(roots[0]);
        expect(roots[6]).to.equal(roots[5]);
        expect(roots[7]).to.equal(roots[5]);
        expect(new Set(roots).size).to.equal(5);

        // A count holds a time and an id, and nothing of who or what.
        for (const count of r.requests()) {
          expect(Object.keys(count.payload)).to.deep.equal(["requested", "requestId"]);
          for (const from of addresses.filter(Boolean))
            expect(count.headers.root).to.not.include(from);
          expect(JSON.stringify([count.payload, count.headers.root])).to.not.match(
            /some_user|some-password/
          );
        }
      });
      it("counts all of four registrations from one address at the same moment, and refuses none on a number", async () => {
        replace(deps, "hash", fake.resolves("some-hash"));
        const r = runtime();

        const results = await Promise.allSettled(
          [1, 2, 3, 4].map((number) => ask(r, number, ip))
        );

        expect(results.map((result) => result.value?.status)).to.deep.equal([
          202, 202, 202, 202,
        ]);
        expect(r.requests().map((e) => e.headers.number)).to.deep.equal([0, 1, 2, 3]);
      });
      it("answers with the limit, and not a refused number, when the limit is reached while a count is tried again", async () => {
        replace(deps, "hash", fake.resolves("some-hash"));
        const r = runtime();
        await ask(r, 1, ip);

        // Six at once, with four left.
        const results = await Promise.allSettled(
          [2, 3, 4, 5, 6, 7].map((number) => ask(r, number, ip))
        );

        expect(
          results.map((result) => result.value?.status).filter(Boolean)
        ).to.deep.equal([202, 202, 202, 202]);
        for (const { reason } of results.filter((result) => result.reason)) {
          expect(reason.statusCode).to.equal(409);
          expect(reason.toJSON().info.reason).to.equal("requests");
        }
        expect(r.requests()).to.have.lengthOf(5);
        // The two refused claimed nothing.
        expect(
          r.events("core.account").filter((e) => e.headers.action == "register-username")
        ).to.have.lengthOf(5);
      });
      it("counts both of two registrations from one address at the same moment", async () => {
        replace(deps, "hash", fake.resolves("some-hash"));
        const r = runtime();

        const replies = await Promise.all([ask(r, 1, ip), ask(r, 2, ip)]);

        expect(replies.map((reply) => reply.status)).to.deep.equal([202, 202]);
        expect(r.requests().map((e) => e.headers.number)).to.deep.equal([0, 1]);
      });
    });
    it("finishes a pushed registration without signing, and the session then gets its token", async () => {
      const r = runtime();
      r.fail.step = "principal-setup";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;

      // The event's notice, with nobody waiting.
      const completion = await r.runEvent({ rule, event: r.register() });

      expect(r.order).to.deep.equal(["register-username", ...steps]);
      expect(completion.payload.source).to.equal(r.register().hash);
      expect(r.signed).to.deep.equal([]);

      const reply = await r.request();

      expect(reply.status).to.equal(202);
      expect(reply.body._tokens[0].value).to.equal("signed-token-1");
    });
    it("does the work once when the request and the notice run at the same moment", async () => {
      const r = runtime({ push: true });

      const reply = await r.request();
      const completion = await r.pushed();

      expect(r.order).to.deep.equal([
        "register-username",
        ...steps,
        "access",
        "answered",
      ]);
      expect(r.upgrades.size).to.equal(1);
      expect(completion).to.deep.equal(
        r.kept.get(`${r.register().hash} complete`)[0]
      );
      expect(reply.status).to.equal(202);
      // Only the request signed.
      expect(r.signed).to.have.lengthOf(1);
    });
    it("finishes the account of a session that ended before its upgrade, as it does any other", async () => {
      const r = runtime();
      r.fail.step = "principal-setup";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;
      r.ended.add(session.root);

      const completion = await rerun({
        options: r.options,
        rule,
        event: r.register(),
        countsFn: r.counts,
      });

      // The account has its principal, and the session was left alone.
      const { principal } = r.register().payload;
      expect(r.order).to.deep.equal([
        "register-username",
        "principal-setup",
        "complete",
      ]);
      expect(completion.headers.number).to.equal(1);
      expect(completion.payload).to.deep.equal({
        source: r.register().hash,
        outcome: "registered",
        account,
        principal,
      });
      expect(r.upgrades.size).to.equal(0);

      // The ended session is refused its token by `session.access`, and the
      // username stays the account's.
      expect((await thrownBy(() => r.request())).statusCode).to.equal(400);
      expect((await thrownBy(() => r.request(other))).statusCode).to.equal(409);
      expect(r.signed).to.deep.equal([]);
    });
    it("finishes an unfinished account for the command that signs in, from another session, and registers, counts and signs nothing", async () => {
      const r = runtime();
      r.fail.step = "principal-setup";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;
      const before = r.events("core.account").length;

      const other = { ...context, session: { ...session, root: "another" } };
      const reply = await r.request(other, payload, {
        options: { finish: true },
      });

      // Answered with nothing, once the work of the stored event is done.
      expect(reply).to.deep.equal({ status: 204 });
      expect(r.order).to.deep.equal(["register-username", ...steps]);
      // Only the completion was added to the account's store.
      expect(r.events("core.account").length).to.equal(before + 1);
      expect(r.signed).to.deep.equal([]);
      // It was the registering session that was given the account.
      expect([...r.upgrades.values()]).to.deep.equal([
        { account, principal: r.register().payload.principal },
      ]);

      // Asked again for a finished account, it writes nothing.
      const counts = await r.counts();
      await r.request(other, payload, { options: { finish: true } });
      expect(await r.counts()).to.deep.equal(counts);
    });
    it("finishes the account of a session that was given another account before its upgrade, and signs it nothing", async () => {
      const r = runtime();
      r.taken.add(session.root);

      // The session's own stored account is not this one, so `session.access`
      // refuses it, the first time and when it asks again.
      for (const _ of [1, 2])
        expect((await thrownBy(() => r.request())).statusCode).to.equal(403);

      expect(r.order).to.deep.equal([
        "register-username",
        "principal-setup",
        "complete",
      ]);
      const [completion] = r.kept.get(`${r.register().hash} complete`);
      expect(completion.payload.outcome).to.equal("registered");
      expect(r.upgrades.size).to.equal(0);
      expect(r.signed).to.deep.equal([]);
      // The notice finds the work done.
      expect(await r.runEvent({ rule, event: r.register() })).to.deep.equal(
        completion
      );
    });
    it("leaves an upgrade that fails for any other reason to be tried again, a 400 with no reason too", async () => {
      for (const statusCode of [500, 400]) {
        const r = runtime();
        r.fail.step = "session-upgrade";
        r.fail.error = Object.assign(new Error("some-error"), { statusCode });

        const error = await thrownBy(() => r.request());

        expect(error).to.equal(r.fail.error);
        expect(r.kept.has(`${r.register().hash} complete`)).to.be.false;
      }
    });
    it("writes the same steps when the work is run again", async () => {
      const r = runtime();
      r.fail.step = "principal-setup";
      r.fail.error = new Error("the store was not reached");
      await thrownBy(() => r.request());
      r.fail.step = undefined;

      await rerun({
        options: r.options,
        rule,
        event: r.register(),
        countsFn: r.counts,
      });

      expect(r.order).to.deep.equal(["register-username", ...steps]);
    });
  });
});
