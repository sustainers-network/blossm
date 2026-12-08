import assert from "node:assert/strict";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

const service = "some-service";
const network = "some.network";
const project = "some-project";
const email = "some@email.com";
const emailHmac = "some-hmac-email";
const emailEncrypted = "some-encrypted-email";
// The root worked out from `some-hmac-email`: SHA-256 of `account.identity`,
// `email` and the HMAC, shaped as a uuid. `session.save` works out the same.
const claimRoot = "17773176-b16d-4dfa-b70d-52fa1fdee530";
const reference = (root) => ({ root, service, network });
const accountRoot = "some-account-root";
const payload = { email };
const context = { account: reference(accountRoot) };
// A username account whose setup finished, as the store holds it.
const registered = {
  root: accountRoot,
  lastEventNumber: 1,
  state: {
    username: "some-username",
    password: "some-hash",
    account: reference(accountRoot),
    outcome: "registered",
  },
};
const challenge = reference("some-challenge-root");
const tokens = [{ type: "challenge", value: "some-token" }];

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// What the command does for an account and for what has the address.
const run = async ({ account = registered, held, commandFn } = {}) => {
  const given = {
    aggregateFn: fake.resolves(account),
    queryAggregatesFn: fake.resolves(held ? [held] : []),
    commandFn:
      commandFn ||
      fake.resolves({
        body: { _tokens: tokens, receipt: { challenge } },
        statusCode: 202,
      }),
  };
  try {
    return { ...given, result: await main({ payload, context, ...given }) };
  } catch (error) {
    return { ...given, error };
  }
};

describe("Command handler unit tests", () => {
  beforeEach(() => {
    replace(deps, "secret", fake.resolves("some-hmac-secret"));
    replace(deps, "hmacCreate", fake.resolves(emailHmac));
    replace(deps, "encrypt", fake.resolves(emailEncrypted));
  });
  afterEach(() => {
    restore();
  });

  it("mails the address a code whose answer writes the claim and the address together, both numbered, and writes nothing itself", async () => {
    const { result, aggregateFn, queryAggregatesFn, commandFn } = await run();

    assert.deepEqual(result, {
      response: { receipt: { challenge } },
      statusCode: 202,
      tokens,
    });
    // Nothing of its own to write: the address is nobody's until the code
    // is answered.
    assert.equal(result.events, undefined);
    assert.deepEqual(aggregateFn.firstCall.args, [accountRoot]);
    assert.deepEqual(deps.hmacCreate.firstCall.args, [
      { secret: "some-hmac-secret", message: email },
    ]);
    assert.deepEqual(queryAggregatesFn.firstCall.args, [
      { domain: "account", queryPairs: [{ key: "emailHmac", value: emailHmac }] },
    ]);
    assert.deepEqual(deps.encrypt.firstCall.args, [
      {
        message: email,
        key: "address",
        ring: "email",
        location: "global",
        project,
        format: "base64",
      },
    ]);
    assert.deepEqual(commandFn.args, [
      [
        {
          name: "issue",
          domain: "challenge",
          payload: { email },
          options: {
            events: [
              {
                domain: "account",
                service,
                action: "claim-email",
                root: claimRoot,
                correctNumber: 0,
                payload: { emailHmac, account: reference(accountRoot) },
              },
              {
                domain: "account",
                service,
                action: "set-email",
                root: accountRoot,
                // The account's next event, counted from when it was read.
                correctNumber: 2,
                payload: { emailEncrypted, emailClaim: reference(claimRoot) },
              },
            ],
          },
        },
      ],
    ]);
    // The address goes to the command that mails it, and into no event.
    assert(!JSON.stringify(commandFn.firstCall.args[0].options).includes(email));
    assert(!JSON.stringify(result).includes(email));
  });

  it("answers nothing, and mails nothing, for the address the account already has", async () => {
    const { result, commandFn } = await run({
      account: {
        ...registered,
        lastEventNumber: 2,
        state: { ...registered.state, emailClaim: reference(claimRoot) },
      },
      held: {
        root: claimRoot,
        state: { emailHmac, account: reference(accountRoot) },
      },
    });

    // The runtime answers 204 for a command that returns nothing.
    assert.equal(result, undefined);
    assert.equal(commandFn.callCount, 0);
    assert.equal(deps.encrypt.callCount, 0);
  });

  for (const [name, held] of Object.entries({
    "another username account's claim": {
      root: claimRoot,
      state: { emailHmac, account: reference("some-other-account-root") },
    },
    "an account registered with it": {
      root: "some-email-account-root",
      state: {
        emailHmac,
        account: reference("some-email-account-root"),
        principal: reference("some-principal-root"),
      },
    },
    // As accounts were stored before they named themselves, on a root that
    // is not worked out from the address.
    "an account registered with it that holds no reference to itself": {
      root: "some-old-account-root",
      state: {
        emailHmac,
        emailEncrypted: "some-other-encrypted-email",
        principal: reference("some-principal-root"),
      },
    },
  }))
    it(`refuses an address that is ${name} with 409 email-unavailable, without the address, and mails nothing`, async () => {
      const { error, commandFn } = await run({ held });

      assert.equal(error.statusCode, 409);
      assert.equal(error.message, "This email isn't available.");
      assert.deepEqual(error.info(), { reason: "email-unavailable" });
      assert(!JSON.stringify(error).includes(email));
      assert.equal(commandFn.callCount, 0);
      assert.equal(deps.encrypt.callCount, 0);
    });

  it("refuses an account that has another address with 409, whether or not the one it asks for is anyone's", async () => {
    const account = {
      ...registered,
      lastEventNumber: 2,
      state: {
        ...registered.state,
        emailClaim: reference("some-other-claim-root"),
      },
    };
    const answers = [];
    for (const held of [
      undefined,
      { root: claimRoot, state: { emailHmac, account: reference("some-other-account-root") } },
    ]) {
      const { error, commandFn } = await run({ account, held });

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.info(), { reason: "account-has-email" });
      assert.equal(commandFn.callCount, 0);
      answers.push(JSON.stringify(error));
    }
    assert.equal(answers[0], answers[1]);
  });

  it("refuses an account with no username with 400, and one still being set up with 409, before anything is read about the address", async () => {
    for (const [state, statusCode, reason] of [
      [{ emailHmac, account: reference(accountRoot) }, 400, "no-username"],
      [{ ...registered.state, outcome: undefined }, 409, "registering"],
    ]) {
      const { error, queryAggregatesFn, commandFn } = await run({
        account: { ...registered, state },
      });

      assert.equal(error.statusCode, statusCode);
      assert.deepEqual(error.info(), { reason });
      assert.equal(deps.secret.callCount, 0);
      assert.equal(queryAggregatesFn.callCount, 0);
      assert.equal(commandFn.callCount, 0);
    }
  });

  it("passes on what the issue command refuses", async () => {
    const refusal = Object.assign(new Error("Too many codes."), { statusCode: 409 });

    const { error } = await run({ commandFn: fake.rejects(refusal) });

    assert.equal(error, refusal);
  });
});
