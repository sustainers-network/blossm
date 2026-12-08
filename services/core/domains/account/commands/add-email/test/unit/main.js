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

// The roots requests are counted on: SHA-256 of `account.add-email`, what is
// counted and its name, shaped as a uuid.
const accountCount = "265ecaac-b290-470e-9817-62fa182f3a57";
const ip = "203.0.113.7";
const callerCount = "2b05263c-d469-40b0-be03-5c56ccb9bc3d";
// A count that holds `times` requests made `ago` milliseconds ago.
const counted = (times, ago = 0) => ({
  lastEventNumber: times - 1,
  state: {
    requests: Array(times).fill(new Date(Date.now() - ago).toISOString()),
  },
});
const held = {
  root: claimRoot,
  state: { emailHmac, account: reference("some-other-account-root") },
};

// What the command does for an account and for what has the address.
// `counts` are the counts the store holds, by root.
const run = async ({
  account = registered,
  held,
  commandFn,
  counts = {},
  logEventsFn = fake.resolves(),
  from = ip,
} = {}) => {
  const given = {
    aggregateFn: fake(async (root) =>
      root == accountRoot ? account : counts[root]
    ),
    logEventsFn,
    generateRootFn: fake.returns("some-request-id"),
    ip: from,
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
            purpose: "add-email",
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

  it("counts the request against the caller and the account, together and numbered, before it issues or refuses", async () => {
    for (const asked of [undefined, held]) {
      const order = [];
      const logEventsFn = fake(async () => order.push("counted"));
      const { aggregateFn } = await run({
        held: asked,
        logEventsFn,
        counts: { [accountCount]: counted(2) },
        commandFn: fake(async () => {
          order.push("issued");
          return { body: { _tokens: tokens, receipt: { challenge } }, statusCode: 202 };
        }),
      });

      assert.deepEqual(order, asked ? ["counted"] : ["counted", "issued"]);
      assert.equal(logEventsFn.callCount, 1);
      const [events] = logEventsFn.firstCall.args;
      assert.deepEqual(
        events.map(({ root, action, correctNumber }) => [root, action, correctNumber]),
        [
          [callerCount, "request", 0],
          [accountCount, "request", 2],
        ]
      );
      for (const { payload } of events) {
        assert.deepEqual(Object.keys(payload), ["requested", "requestId"]);
        assert(!JSON.stringify(payload).includes(email));
      }
      assert.deepEqual(aggregateFn.args.slice(1), [
        [callerCount, { notFoundThrows: false }],
        [accountCount, { notFoundThrows: false }],
      ]);
    }
  });

  for (const [name, root] of Object.entries({
    "from one address": callerCount,
    "by one account": accountCount,
  }))
    it(`refuses a sixth request ${name} within 15 minutes with 409, the same whether or not the address is anyone's, and writes and mails nothing`, async () => {
      const answers = [];
      for (const asked of [undefined, held]) {
        const { error, logEventsFn, commandFn } = await run({
          held: asked,
          counts: { [root]: counted(5, 14 * 60 * 1000) },
        });

        assert.equal(error.statusCode, 409);
        assert.deepEqual(error.info(), { reason: "requests" });
        assert.equal(logEventsFn.callCount, 0);
        assert.equal(commandFn.callCount, 0);
        assert.equal(deps.encrypt.callCount, 0);
        answers.push(JSON.stringify(error));
      }
      // The refusal says nothing of the address.
      assert.equal(answers[0], answers[1]);
      assert(!answers[0].includes(email));
    });

  it("lets a request through once the five before it are more than 15 minutes old, and a fifth within them", async () => {
    for (const counts of [
      { [callerCount]: counted(5, 15 * 60 * 1000 + 1000), [accountCount]: counted(5, 15 * 60 * 1000 + 1000) },
      { [callerCount]: counted(4), [accountCount]: counted(4) },
    ]) {
      const { result, logEventsFn } = await run({ counts });

      assert.equal(result.statusCode, 202);
      assert.equal(logEventsFn.callCount, 1);
    }
  });

  it("counts nothing for the address the account already has, nor for an account that has another", async () => {
    const account = {
      ...registered,
      lastEventNumber: 2,
      state: { ...registered.state, emailClaim: reference(claimRoot) },
    };
    // Neither answer says anything of an address that is not the account's,
    // so neither is held back by the counts being full.
    const counts = { [callerCount]: counted(5), [accountCount]: counted(5) };
    const own = await run({
      account,
      counts,
      held: { root: claimRoot, state: { emailHmac, account: reference(accountRoot) } },
    });
    const another = await run({ account, counts, held });

    assert.equal(own.result, undefined);
    assert.equal(own.error, undefined);
    assert.deepEqual(another.error.info(), { reason: "account-has-email" });
    assert.equal(own.logEventsFn.callCount + another.logEventsFn.callCount, 0);
  });

  it("reads a count again when its number was taken at the same moment, until it is written or the limit is seen", async () => {
    const taken = Object.assign(new Error("taken"), { statusCode: 412 });
    let tries = 0;
    const written = await run({
      logEventsFn: fake(async () => {
        if (tries++ == 0) throw taken;
      }),
    });
    assert.equal(written.result.statusCode, 202);
    assert.equal(written.logEventsFn.callCount, 2);

    // Every write loses, each to one more counted: the fifth ends it.
    const counts = {};
    const lost = await run({
      counts,
      logEventsFn: fake(async () => {
        counts[accountCount] = counted((counts[accountCount]?.lastEventNumber ?? -1) + 2);
        throw taken;
      }),
    });
    assert.deepEqual(lost.error.info(), { reason: "requests" });
    assert.equal(lost.logEventsFn.callCount, 5);
    assert.equal(lost.commandFn.callCount, 0);

    // Any other failure to count is passed on, with nothing issued.
    const failure = new Error("store down");
    const failed = await run({ logEventsFn: fake.rejects(failure) });
    assert.equal(failed.error, failure);
    assert.equal(failed.commandFn.callCount, 0);
  });

  it("holds the addresses of one IPv6 /64 to one count, and requests with no usable address to another", async () => {
    const rootOf = async (from) =>
      (await run({ from })).logEventsFn.firstCall.args[0][0].root;

    assert.equal(await rootOf("2001:db8:1:2::1"), "66b80957-7300-457f-b11d-50eb0549f4d2");
    assert.equal(await rootOf("2001:db8:1:2:ffff::9"), "66b80957-7300-457f-b11d-50eb0549f4d2");
    assert.equal(await rootOf(null), "31a5e5b9-716a-454f-95c9-fb2a52b5704d");
    assert.equal(await rootOf("1.2.3.4, 5.6.7.8"), "31a5e5b9-716a-454f-95c9-fb2a52b5704d");
  });

  it("passes on what the issue command refuses", async () => {
    const refusal = Object.assign(new Error("Too many codes."), { statusCode: 409 });

    const { error } = await run({ commandFn: fake.rejects(refusal) });

    assert.equal(error, refusal);
  });
});
