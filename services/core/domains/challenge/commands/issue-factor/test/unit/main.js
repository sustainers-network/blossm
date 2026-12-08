import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import handler from "../../main.js";
import deps from "../../deps.js";

// The command, with a store that takes any write and an id for each count
// unless a test gives its own.
const main = (args) =>
  handler({
    logEventsFn: async () => {},
    generateRootFn: () => "some-request-id",
    ...args,
  });

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const project = "some-project";
const now = Date.parse("2026-12-08T12:00:00.000Z");
const proof = "some-proof-root";
const context = { session: { root: "some-session-root", service, network } };
const account = { root: "some-account-root", service, network };
const principal = { root: "some-principal-root", service, network };
const upgrade = { account, principal };
const events = [{ domain: "principal", service, action: "add-roles" }];
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// A password found right that asks for a code, as the store holds it.
const proved = (state) => ({
  lastEventNumber: 1,
  state: {
    authenticationNumber: 0,
    method: "password",
    required: { method: "email" },
    upgrade,
    events,
    claims,
    outcome: "next-factor",
    ...state,
  },
});
// What `challenge.issue` answers.
const issued = (root) => ({
  body: {
    _tokens: [{ type: "challenge", value: "some-challenge-token" }],
    receipt: { challenge: { root, service, network } },
  },
  statusCode: 202,
});
// The stores: the first proof, the account, and the second challenge when
// `made` gives one.
const stores = ({ first = proved(), made } = {}) =>
  fake(async (root, { domain } = {}) =>
    domain == "account"
      ? { state: { emailEncrypted: "some-encrypted-email" } }
      : root == proof
      ? first
      : made
  );
const thrownBy = async (args) => {
  try {
    await main({ context, options: { proof }, ...args });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  let clock;
  let decrypt;
  beforeEach(() => {
    clock = useFakeTimers({ now, toFake: ["Date"] });
    decrypt = fake.resolves("some@email.com");
    replace(deps, "decrypt", decrypt);
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("has a code mailed to the account's address for a password's proof, on a root worked out from the session and the proof, with what the proof carried", async () => {
    const commandFn = fake(async ({ options }) => issued(options.root));
    const aggregateFn = stores();

    const result = await main({
      context,
      options: { proof },
      aggregateFn,
      commandFn,
    });

    const [{ options }] = commandFn.firstCall.args;
    expect(options.root).to.match(uuid);
    expect(commandFn).to.have.been.calledOnceWith({
      name: "issue",
      domain: "challenge",
      payload: { email: "some@email.com" },
      claims,
      options: {
        root: options.root,
        method: "email",
        flow: options.flow,
        upgrade,
        events,
      },
    });
    expect(decrypt).to.have.been.calledOnceWith({
      message: "some-encrypted-email",
      key: "address",
      ring: "email",
      location: "global",
      project,
    });
    expect(aggregateFn).to.have.been.calledWith(account.root, {
      domain: "account",
    });
    expect(result).to.deep.equal({
      response: {
        receipt: { challenge: { root: options.root, service, network } },
        required: { method: "email" },
      },
      statusCode: 202,
      tokens: [{ type: "challenge", value: "some-challenge-token" }],
    });
    // The address is handed on and never answered.
    expect(JSON.stringify(result)).to.not.include("some@email.com");
  });

  it("works out the same root each time for one proof, and another for another session, proof, number or method", async () => {
    const rootFor = async ({ from = context, of = proof, first } = {}) => {
      const commandFn = fake(async ({ options }) => issued(options.root));
      await main({
        context: from,
        options: { proof: of },
        aggregateFn: fake(async (root, { domain } = {}) =>
          domain == "account"
            ? { state: { emailEncrypted: "some-encrypted-email" } }
            : root == of
            ? first ?? proved()
            : undefined
        ),
        commandFn,
      });
      return commandFn.firstCall.args[0].options.root;
    };

    const root = await rootFor();
    expect(await rootFor()).to.equal(root);
    const others = [
      await rootFor({
        from: { session: { ...context.session, root: "some-other-session-root" } },
      }),
      await rootFor({ of: "some-other-proof-root" }),
      // The password proved again, at another number.
      await rootFor({ first: proved({ authenticationNumber: 3 }) }),
      await rootFor({ first: proved({ required: { method: "password" } }) }),
    ];
    expect(new Set([root, ...others]).size).to.equal(5);
  });

  it("asks for a password after an answered code, reads no address and mails nothing", async () => {
    const commandFn = fake(async ({ options }) => issued(options.root));
    const aggregateFn = stores({
      first: {
        lastEventNumber: 2,
        state: {
          answered: "some-date",
          answerNumber: 1,
          method: "email",
          required: { method: "password" },
          upgrade,
          claims,
          outcome: "next-factor",
        },
      },
    });

    const result = await main({
      context,
      options: { proof },
      aggregateFn,
      commandFn,
    });

    const [{ options }] = commandFn.firstCall.args;
    expect(commandFn).to.have.been.calledOnceWith({
      name: "issue",
      domain: "challenge",
      payload: {},
      claims,
      options: {
        root: options.root,
        method: "password",
        flow: options.flow,
        upgrade,
      },
    });
    expect(decrypt).to.not.have.been.called;
    expect(aggregateFn).to.not.have.been.calledWith(account.root);
    expect(result.response.required).to.deep.equal({ method: "password" });
  });

  it("asks for an authenticator app's code after either first proof, names the account it is checked against, and reads no address", async () => {
    for (const first of [
      proved({ required: { method: "app" }, factorAccount: account }),
      {
        lastEventNumber: 2,
        state: {
          answered: "some-date",
          answerNumber: 1,
          method: "email",
          required: { method: "app" },
          factorAccount: account,
          claims,
          outcome: "next-factor",
        },
      },
    ]) {
      const commandFn = fake(async ({ options }) => issued(options.root));
      const aggregateFn = stores({ first });

      const result = await main({ context, options: { proof }, aggregateFn, commandFn });

      const [{ options }] = commandFn.firstCall.args;
      expect(options).to.deep.equal({
        root: options.root,
        method: "app",
        account,
        flow: options.flow,
        ...(first.state.upgrade && { upgrade, events }),
      });
      expect(commandFn.firstCall.args[0].payload).to.deep.equal({});
      expect(decrypt).to.not.have.been.called;
      expect(result.response.required).to.deep.equal({ method: "app" });
    }
  });

  it("picks up a challenge that is there and can still sign in, and reads no address for it", async () => {
    for (const state of [
      // Not answered yet, with tries left and time to go.
      { expires: new Date(now + 1000).toISOString(), attempts: 4 },
      // Answered, and its work not finished.
      { answered: "some-date", expires: new Date(now - 1000).toISOString() },
      // Answered and finished well.
      { answered: "some-date", outcome: "completed", attempts: 5 },
    ]) {
      const commandFn = fake(async ({ options }) => issued(options.root));

      const result = await main({
        context,
        options: { proof },
        aggregateFn: stores({ made: { lastEventNumber: 0, state } }),
        commandFn,
      });

      expect(commandFn.firstCall.args[0].payload).to.deep.equal({});
      expect(decrypt).to.not.have.been.called;
      expect(result.statusCode).to.equal(202);
    }
  });

  describe("the count of second challenges made", () => {
    const ip = "203.0.113.7";
    // One call that makes a challenge: what was counted, and what
    // `challenge.issue` was handed.
    const made = async ({ first, ip, counts = () => undefined } = {}) => {
      const commandFn = fake(async ({ options }) => issued(options.root));
      const logEventsFn = fake();
      const state = first ?? proved();
      let reads = 0;
      const aggregateFn = fake(async (root, { domain } = {}) =>
        domain == "account"
          ? { state: { emailEncrypted: "some-encrypted-email" } }
          : root == proof
          ? state
          : // The second challenge, which is not there, and then the count.
          reads++
          ? counts(root)
          : undefined
      );
      const error = await thrownBy({ ip, aggregateFn, commandFn, logEventsFn });
      return { error, commandFn, logEventsFn, aggregateFn };
    };
    const recent = (number, lastEventNumber = number - 1) => ({
      lastEventNumber,
      state: {
        requests: Array(number).fill(new Date(now - 1000).toISOString()),
      },
    });

    it("counts a challenge that is made, numbered, before it is made, and hands on only where it was counted", async () => {
      const { commandFn, logEventsFn } = await made({ ip });

      const [[counted]] = logEventsFn.firstCall.args;
      expect(logEventsFn).to.have.been.calledOnceWith([
        {
          root: counted.root,
          action: "request",
          correctNumber: 0,
          payload: {
            requested: new Date(now).toISOString(),
            requestId: "some-request-id",
          },
        },
      ]);
      expect(counted.root).to.match(uuid);
      expect(logEventsFn).to.have.been.calledBefore(commandFn);
      expect(commandFn.firstCall.args[0].options.flow).to.deep.equal({
        root: counted.root,
        requestId: "some-request-id",
      });
      // Neither the address nor the account is written.
      expect(JSON.stringify(logEventsFn.args)).to.not.include(ip);
      expect(JSON.stringify(logEventsFn.args)).to.not.include(account.root);
    });

    it("counts for the caller together with the account: an IPv6 host by its first four groups, requests with no usable address together, and an app's by the account it is checked against", async () => {
      const root = async (given) =>
        (await made(given)).logEventsFn.firstCall.args[0][0].root;
      const other = { ...account, root: "some-other-account-root" };

      const mine = await root({ ip });
      expect(await root({ ip })).to.equal(mine);
      const roots = [
        mine,
        await root({ ip: "203.0.113.8" }),
        await root({ ip: "2001:db8:1:2::1" }),
        await root({}),
        await root({ ip, first: proved({ upgrade: { account: other, principal } }) }),
      ];
      expect(new Set(roots).size).to.equal(5);
      expect(await root({ ip: "2001:db8:1:2:aaaa:bbbb:cccc:dddd" })).to.equal(
        roots[2]
      );
      expect(await root({ ip: "not-an-address" })).to.equal(roots[3]);
      // The account of the app, whatever the sign-in gives the session, and
      // when it gives it nothing.
      expect(
        await root({
          ip,
          first: proved({
            required: { method: "app" },
            factorAccount: account,
            upgrade: undefined,
          }),
        })
      ).to.equal(mine);
    });

    it("lets one caller have five made for an account in 15 minutes, and makes no sixth", async () => {
      const fifth = await made({ ip, counts: () => recent(4) });
      expect(fifth.error).to.equal(undefined);
      expect(fifth.logEventsFn.firstCall.args[0][0].correctNumber).to.equal(4);

      const sixth = await made({ ip, counts: () => recent(5) });

      expect(sixth.error.statusCode).to.equal(409);
      expect(sixth.error.toJSON().info).to.deep.equal({ reason: "requests" });
      expect(sixth.logEventsFn).to.not.have.been.called;
      expect(sixth.commandFn).to.not.have.been.called;
      expect(decrypt).to.have.been.calledOnce;

      // Counted again once the window has passed. One taken back is not
      // there to count: the store keeps only what is still counted.
      clock.tick(15 * 60 * 1000);
      expect((await made({ ip, counts: () => recent(5) })).error).to.equal(
        undefined
      );
    });

    it("counts nothing for a challenge that is there", async () => {
      const logEventsFn = fake();
      const commandFn = fake(async ({ options }) => issued(options.root));

      await main({
        context,
        ip,
        options: { proof },
        aggregateFn: stores({
          made: {
            lastEventNumber: 0,
            state: { expires: new Date(now + 1000).toISOString() },
          },
        }),
        commandFn,
        logEventsFn,
      });

      expect(logEventsFn).to.not.have.been.called;
      expect(commandFn.firstCall.args[0].options).to.not.have.property("flow");
    });

    it("counts again when another took its number, until it is written or the limit is reached, and passes on any other failure", async () => {
      const taken = Object.assign(new Error("Taken."), { statusCode: 412 });
      const commandFn = fake(async ({ options }) => issued(options.root));
      let reads = 0;
      let counted = 3;
      const aggregateFn = fake(async (root, { domain } = {}) =>
        domain == "account"
          ? { state: { emailEncrypted: "some-encrypted-email" } }
          : root == proof
          ? proved()
          : reads++
          ? recent(counted++)
          : undefined
      );
      // Its number is taken each time: read at three and at four, and at
      // five it is refused.
      const logEventsFn = fake.rejects(taken);

      const error = await thrownBy({ ip, aggregateFn, commandFn, logEventsFn });

      expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
      expect(logEventsFn).to.have.been.calledTwice;
      expect(logEventsFn.secondCall.args[0][0].correctNumber).to.equal(4);
      expect(commandFn).to.not.have.been.called;

      const down = Object.assign(new Error("Down."), { statusCode: 503 });
      const once = fake.rejects(down);
      expect(
        await thrownBy({ ip, aggregateFn: stores(), commandFn, logEventsFn: once })
      ).to.equal(down);
      expect(once).to.have.been.calledOnce;
      expect(commandFn).to.not.have.been.called;
    });
  });

  it("refuses a challenge that can no longer sign anyone in, so that its proof is made again, and asks for none", async () => {
    for (const state of [
      // Expired before it was answered.
      { expires: new Date(now).toISOString() },
      // Answered wrong too many times.
      { expires: new Date(now + 1000).toISOString(), attempts: 5 },
      // Answered, and ended in a refusal.
      { answered: "some-date", outcome: "stale-merge" },
      { answered: "some-date", outcome: "session-terminated" },
    ]) {
      const commandFn = fake();

      const error = await thrownBy({
        aggregateFn: stores({ made: { lastEventNumber: 0, state } }),
        commandFn,
      });

      expect(error.statusCode, JSON.stringify(state)).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({ reason: "factor-spent" });
      expect(commandFn).to.not.have.been.called;
    }
  });

  it("refuses a proof that is not there, was not accepted or asks for nothing more with 400, and asks for no challenge", async () => {
    for (const first of [
      undefined,
      // A challenge that was issued and not answered.
      { lastEventNumber: 0, state: { required: { method: "password" } } },
      // An accepted proof that signs in by itself.
      proved({ required: undefined }),
    ]) {
      const commandFn = fake();

      const error = await thrownBy({
        aggregateFn: stores({ first: first ?? null }),
        commandFn,
      });

      expect(error.statusCode).to.equal(400);
      expect(commandFn).to.not.have.been.called;
    }
    const commandFn = fake();
    expect((await thrownBy({ options: {}, commandFn })).statusCode).to.equal(400);
  });

  it("asks again while a number it writes at is taken, and passes on any other failure at once", async () => {
    const taken = Object.assign(new Error("Taken."), { statusCode: 412 });
    let calls = 0;
    // The count's number is taken, then the challenge's, and then it is there.
    const commandFn = fake(async ({ options }) => {
      if (++calls < 3) throw taken;
      return issued(options.root);
    });

    const result = await main({
      context,
      options: { proof },
      aggregateFn: stores(),
      commandFn,
    });

    expect(commandFn).to.have.been.calledThrice;
    expect(commandFn.thirdCall.args).to.deep.equal(commandFn.firstCall.args);
    expect(result.statusCode).to.equal(202);

    // The limit on codes is what ends the tries.
    const limit = Object.assign(new Error("Too many."), { statusCode: 409 });
    let tries = 0;
    const counted = fake(async () => {
      throw ++tries < 5 ? taken : limit;
    });
    expect(await thrownBy({ aggregateFn: stores(), commandFn: counted })).to.equal(
      limit
    );

    const down = Object.assign(new Error("Down."), { statusCode: 503 });
    const once = fake.rejects(down);
    expect(await thrownBy({ aggregateFn: stores(), commandFn: once })).to.equal(
      down
    );
    expect(once).to.have.been.calledOnce;
  });
});
