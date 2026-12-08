import assert from "node:assert/strict";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

const service = "some-service";
const network = "some.network";
const project = "some-project";
const username = "some-username";
// The root `account.register` gives the account of `some-username`.
const accountRoot = "898cb85a-2ec5-4b46-9ed2-969b1d4a58c1";
const newPassword = "some-new-password";
const payload = { username, newPassword };
const email = "some@email.com";
const reference = (root) => ({ root, service, network });
const context = { session: reference("some-session-root") };
// A username account whose setup finished, as the store holds it.
const registered = {
  root: accountRoot,
  lastEventNumber: 1,
  state: {
    username,
    password: "some-old-hash",
    account: reference(accountRoot),
    principal: reference("some-principal-root"),
    outcome: "registered",
  },
};
// The same account once an email was added to it.
const withEmail = {
  ...registered,
  lastEventNumber: 2,
  state: {
    ...registered.state,
    emailEncrypted: "some-encrypted-email",
    emailClaim: reference("some-claim-root"),
  },
};
const tokens = [{ type: "challenge", value: "some-token" }];

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// What the command answers and sends for the account its username has.
// `challenge.issue` answers each call with a challenge of its own.
const run = async ({ account, sent = payload, from = context } = {}) => {
  const aggregateFn = fake.resolves(account);
  const commandFn = fake(async () => ({
    body: {
      _tokens: tokens,
      receipt: { challenge: reference(`challenge-${commandFn.callCount}`) },
    },
    statusCode: 202,
  }));
  try {
    const result = await main({
      payload: sent,
      context: from,
      aggregateFn,
      commandFn,
    });
    return { result, aggregateFn, commandFn };
  } catch (error) {
    return { error, aggregateFn, commandFn };
  }
};

describe("Command handler unit tests", () => {
  beforeEach(() => {
    replace(deps, "hash", fake.resolves("some-new-hash"));
    replace(deps, "decrypt", fake.resolves(email));
  });
  afterEach(() => {
    restore();
  });

  it("answers a username nobody has, an account with no email and one with an email with the same status and body", async () => {
    const answers = [];
    for (const account of [undefined, registered, withEmail]) {
      const { result } = await run({ account });
      // Each challenge has a root of its own, as every challenge does.
      const { root, ...where } = result.response.receipt.challenge;
      assert.equal(typeof root, "string");
      answers.push({
        ...result,
        response: { ...result.response, receipt: { challenge: where } },
      });
    }

    assert.deepEqual(answers[0], {
      response: {
        message: "If this account has a recovery email, a code was sent.",
        receipt: { challenge: { service, network } },
      },
      statusCode: 202,
      tokens,
    });
    assert.deepEqual(answers[1], answers[0]);
    assert.deepEqual(answers[2], answers[0]);
  });

  it("has an account with an email mailed a code whose answer replaces the password, numbered, and signs the session in", async () => {
    const { aggregateFn, commandFn } = await run({ account: withEmail });

    assert.deepEqual(aggregateFn.firstCall.args, [
      accountRoot,
      { notFoundThrows: false },
    ]);
    assert.deepEqual(deps.decrypt.firstCall.args, [
      {
        message: "some-encrypted-email",
        key: "address",
        ring: "email",
        location: "global",
        project,
      },
    ]);
    assert.deepEqual(commandFn.args, [
      [
        {
          name: "issue",
          domain: "challenge",
          payload: { email },
          options: {
            identity: accountRoot,
            purpose: "recover-password",
            events: [
              {
                domain: "account",
                service,
                action: "set-password",
                root: accountRoot,
                // The account's next event, counted from when it was read.
                correctNumber: 3,
                payload: { password: "some-new-hash" },
              },
            ],
            upgrade: {
              account: reference(accountRoot),
              principal: reference("some-principal-root"),
            },
          },
        },
      ],
    ]);
    // Neither the password nor the address is in anything the challenge
    // will store.
    const options = JSON.stringify(commandFn.firstCall.args[0].options);
    assert(!options.includes(newPassword) && !options.includes(email));
  });

  it("asks for a code of the account's authenticator app after the mailed code, and for nothing more when its second proof is a mailed code", async () => {
    const withFactor = (twoFactor) => ({
      ...withEmail,
      state: { ...withEmail.state, twoFactor },
    });

    const app = await run({ account: withFactor({ method: "app", enabled: true }) });
    const mailed = await run({ account: withFactor({ method: "email", enabled: true }) });
    const off = await run({ account: withFactor({ enabled: false }) });

    const { options } = app.commandFn.firstCall.args[0];
    assert.deepEqual(options.required, { method: "app" });
    assert.deepEqual(options.account, reference(accountRoot));
    // What the code is to write is carried as before, for the second
    // challenge.
    assert.equal(options.events[0].action, "set-password");
    for (const { commandFn } of [mailed, off]) {
      assert.equal("required" in commandFn.firstCall.args[0].options, false);
      assert.equal("account" in commandFn.firstCall.args[0].options, false);
    }
    // The answer is the same either way.
    assert.deepEqual(
      { ...app.result, response: { ...app.result.response, receipt: 0 } },
      { ...off.result, response: { ...off.result.response, receipt: 0 } }
    );
  });

  it("carries no upgrade for a session that has a principal, which signs in with the new password", async () => {
    const { commandFn } = await run({
      account: withEmail,
      from: { ...context, principal: reference("some-session-principal") },
    });

    const { options } = commandFn.firstCall.args[0];
    assert.equal(options.upgrade, undefined);
    assert.equal(options.events[0].action, "set-password");
  });

  for (const [name, account] of Object.entries({
    "a username nobody has": undefined,
    "an account with no email": registered,
    "an account whose setup has not finished": {
      ...registered,
      lastEventNumber: 0,
      state: { ...registered.state, outcome: undefined },
    },
  }))
    it(`has a challenge made for ${name} that is mailed to nobody and carries nothing, counted as any other`, async () => {
      const { commandFn } = await run({ account });

      assert.deepEqual(commandFn.args, [
        [
          {
            name: "issue",
            domain: "challenge",
            payload: {},
            options: { identity: accountRoot, purpose: "recover-password" },
          },
        ],
      ]);
      assert.equal(deps.decrypt.callCount, 0);
      // The hash is made all the same.
      assert.deepEqual(deps.hash.args, [[newPassword]]);
    });

  it("counts each username apart, against the root worked out from it", async () => {
    const { commandFn } = await run({
      sent: { username: "some-other-username", newPassword },
    });

    const { identity } = commandFn.firstCall.args[0].options;
    assert.notEqual(identity, accountRoot);
    assert.match(identity, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  for (const [name, bad] of Object.entries({
    "nine characters": "123456789",
    "nine characters of more than one byte each": "ééééééééé",
    "73 bytes": "a".repeat(73),
    "72 characters that take more than 72 bytes": "é".repeat(72),
  }))
    it(`refuses a new password of ${name} with 400, before anything is read, hashed or issued`, async () => {
      const { error, aggregateFn, commandFn } = await run({
        account: withEmail,
        sent: { username, newPassword: bad },
      });

      assert.equal(error.statusCode, 400);
      assert.deepEqual(error.info(), { reason: "password_length" });
      assert(!JSON.stringify(error).includes(bad));
      assert.equal(aggregateFn.callCount, 0);
      assert.equal(deps.hash.callCount, 0);
      assert.equal(commandFn.callCount, 0);
    });

  it("takes a new password of ten characters, and one of exactly 72 bytes", async () => {
    for (const good of ["1234567890", "a".repeat(72)]) {
      const { result } = await run({ sent: { username, newPassword: good } });
      assert.equal(result.statusCode, 202);
    }
  });
});
