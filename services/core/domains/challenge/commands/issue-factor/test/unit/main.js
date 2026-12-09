import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";

import handler from "../../main.js";
import deps from "../../deps.js";

// Where `challenge.requests` says a second challenge was counted: under the
// id it was given.
const counted = async ({ options }) => ({
  body: { reservation: { root: "some-count-root", requestId: options.requestId } },
});

// The command. What it asks of `challenge.requests` goes to `countFn`, and
// every other command it calls to `commandFn`, so that each is looked at on
// its own.
const main = ({ commandFn, countFn = counted, ...args }) =>
  handler({
    commandFn: (command) =>
      (command.name == "requests" ? countFn : commandFn)(command),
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
// The groups a sign-in is to move a place in, carried beside its events.
const groupTransfers = [{ group: { root: "some-group-root", service, network } }];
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
    groupTransfers,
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
        groupTransfers,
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
        ...(first.state.groupTransfers && { groupTransfers }),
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
    // One call that makes a challenge: what was asked of the count, and what
    // `challenge.issue` was handed.
    const made = async ({ first = proved(), countFn = fake(counted) } = {}) => {
      const commandFn = fake(async ({ options }) => issued(options.root));
      const error = await thrownBy({
        aggregateFn: stores({ first }),
        commandFn,
        countFn,
      });
      return { error, commandFn, countFn };
    };

    it("counts a challenge before it is made, under the challenge's own root, and hands on only where it was counted", async () => {
      const { commandFn, countFn } = await made();

      const { root } = commandFn.firstCall.args[0].options;
      expect(countFn).to.have.been.calledOnceWith({
        domain: "challenge",
        name: "requests",
        options: {
          operation: "reserve",
          kind: "factor",
          identity: account.root,
          requestId: root,
        },
      });
      expect(countFn).to.have.been.calledBefore(commandFn);
      expect(commandFn.firstCall.args[0].options.flow).to.deep.equal({
        root: "some-count-root",
        requestId: root,
      });
    });

    it("counts an app's by the account it is checked against, whatever the sign-in gives the session", async () => {
      const { countFn } = await made({
        first: proved({
          required: { method: "app" },
          factorAccount: account,
          upgrade: undefined,
        }),
      });

      expect(countFn.firstCall.args[0].options.identity).to.equal(account.root);
    });

    it("makes no challenge and reads no address when the count refuses it or cannot be reached", async () => {
      for (const refusal of [
        Object.assign(new Error("Too many."), { statusCode: 409 }),
        Object.assign(new Error("Down."), { statusCode: 503 }),
      ]) {
        const { error, commandFn } = await made({ countFn: fake.rejects(refusal) });

        expect(error).to.equal(refusal);
        expect(commandFn).to.not.have.been.called;
      }
      expect(decrypt).to.not.have.been.called;
    });

    it("counts nothing for a challenge that is there", async () => {
      const countFn = fake(counted);
      const commandFn = fake(async ({ options }) => issued(options.root));

      await main({
        context,
        options: { proof },
        aggregateFn: stores({
          made: {
            lastEventNumber: 0,
            state: { expires: new Date(now + 1000).toISOString() },
          },
        }),
        commandFn,
        countFn,
      });

      expect(countFn).to.not.have.been.called;
      expect(commandFn.firstCall.args[0].options).to.not.have.property("flow");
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
