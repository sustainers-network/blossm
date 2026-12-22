import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake, useFakeTimers } from "sinon";
import { createHash, createHmac } from "node:crypto";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const project = "some-project";
const accountRoot = "some-account-root";
// The start of a 30 second step.
const now = Date.parse("2026-12-08T12:00:00.000Z");
const step = now / 30000;
const secret = Buffer.from("some-secret-of-an-app");
const sealed = "some-encrypted-secret";

// The code an app shows, written apart from the command's own (RFC 6238).
const appCode = (at, key = secret) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(at));
  const mac = createHmac("sha1", key).update(counter).digest();
  const offset = mac[19] & 15;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1e6).padStart(6, "0");
};
const recoveryCode = "00112233445566778899aabbccddeeff";
const otherCode = "ffeeddccbbaa99887766554433221100";
const kept = (code, salt) =>
  `${salt}:${createHash("sha256").update(`${salt}:${code}`).digest("hex")}`;

// An account whose second proof is an authenticator app, as the store holds
// it.
const account = (state) => ({
  root: accountRoot,
  lastEventNumber: 6,
  state: {
    username: "some-username",
    twoFactor: { method: "app", enabled: true },
    authenticatorId: "some-authenticator-id",
    authenticatorSecret: sealed,
    totpStep: step - 10,
    recoveryCodes: [kept(recoveryCode, "some-salt"), kept(otherCode, "some-other-salt")],
    ...state,
  },
});
const minutesAgo = (minutes) => new Date(now - minutes * 60 * 1000).toISOString();
// The stores: the account, and the count of tries when `count` gives one.
const stores = ({ held = account(), count } = {}) =>
  fake(async (root) => (root == accountRoot ? held : count));
const stale = () => Object.assign(new Error("Taken."), { statusCode: 412 });

process.env.GCP_PROJECT = project;

const run = (code, { options, ...args } = {}) =>
  main({
    payload: { code },
    options: { account: accountRoot, ...options },
    aggregateFn: stores(),
    logEventsFn: fake.resolves(),
    generateRootFn: fake.returns("some-request-id"),
    ...args,
  });
// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (...args) => {
  try {
    await run(...args);
  } catch (e) {
    return e;
  }
};
const isWrong = (error) => {
  expect(error.statusCode).to.equal(409);
  expect(error.message).to.equal("This code is wrong.");
  expect(error.toJSON().info).to.deep.equal({ reason: "wrong" });
};

describe("Command handler unit tests", () => {
  let clock;
  let decrypt;
  // What reading the secret does, which a test may set.
  let reads;
  beforeEach(() => {
    clock = useFakeTimers({ now, toFake: ["Date"] });
    reads = async () => secret.toString("hex");
    decrypt = fake((...args) => reads(...args));
    replace(deps, "decrypt", decrypt);
  });
  afterEach(() => {
    clock.restore();
    restore();
  });

  it("takes the code of the step it is, answers the event that records the step and the account's next number, and writes nothing", async () => {
    const logEventsFn = fake.resolves();

    const result = await run(appCode(step), { logEventsFn });

    expect(result).to.deep.equal({
      response: {
        number: 7,
        // The use names the app the code was checked against.
        proof: {
          action: "record-totp-step",
          payload: { totpStep: step, authenticatorId: "some-authenticator-id" },
        },
      },
    });
    expect(logEventsFn).to.not.have.been.called;
    expect(decrypt).to.have.been.calledOnceWith({
      message: sealed,
      key: "secret",
      ring: "authenticator",
      location: "global",
      project,
    });
  });

  it("takes the code of the step before and of the step after, for a clock that is off, and of no step further", async () => {
    for (const off of [-1, 1])
      expect((await run(appCode(step + off))).response.proof.payload.totpStep).to.equal(
        step + off
      );
    for (const off of [-2, 2]) isWrong(await thrownBy(appCode(step + off)));
  });

  it("holds the window to the second: a code is taken from 30 seconds before its step until 30 seconds after it ends", async () => {
    const code = appCode(step);
    for (const [at, taken] of [
      [now - 30001, false],
      [now - 30000, true],
      [now + 59999, true],
      [now + 60000, false],
    ]) {
      clock.setSystemTime(at);
      const error = await thrownBy(code);
      if (taken) expect(error).to.be.undefined;
      else isWrong(error);
    }
  });

  it("refuses a code of the step the account last accepted, and of any before it", async () => {
    const aggregateFn = stores({ held: account({ totpStep: step }) });

    isWrong(await thrownBy(appCode(step), { aggregateFn }));
    isWrong(await thrownBy(appCode(step - 1), { aggregateFn }));
    expect(
      (await run(appCode(step + 1), { aggregateFn })).response.proof.payload.totpStep
    ).to.equal(step + 1);
  });

  it("refuses a wrong code, a code of another secret and anything that is no code, the last before the secret is read", async () => {
    const wrong = appCode(step) == "000000" ? "111111" : "000000";
    isWrong(await thrownBy(wrong));
    isWrong(await thrownBy(appCode(step, Buffer.from("some-other-secret"))));
    decrypt.resetHistory();
    for (const sent of ["", "12345", "1234567", "some-code", "12345a"])
      isWrong(await thrownBy(sent));
    expect(decrypt).to.not.have.been.called;
  });

  it("takes a code typed with spaces", async () => {
    const code = appCode(step);
    expect(
      (await run(`${code.slice(0, 3)} ${code.slice(3)}`)).response.proof.action
    ).to.equal("record-totp-step");
  });

  it("takes a recovery code the account keeps: the event names what is kept of it, and no secret is read", async () => {
    const result = await run(recoveryCode);

    expect(result).to.deep.equal({
      response: {
        number: 7,
        proof: {
          action: "use-recovery-code",
          payload: {
            recoveryCode: kept(recoveryCode, "some-salt"),
            authenticatorId: "some-authenticator-id",
          },
        },
      },
    });
    expect(decrypt).to.not.have.been.called;
    // Typed with dashes and capitals, it is the same code.
    expect(
      (await run("0011-2233-4455-6677-8899-AABB-CCDD-EEFF")).response
    ).to.deep.equal(result.response);
    // Once the account keeps only the others, it is no code of the account.
    isWrong(
      await thrownBy(recoveryCode, {
        aggregateFn: stores({
          held: account({ recoveryCodes: [kept(otherCode, "some-other-salt")] }),
        }),
      })
    );
    isWrong(await thrownBy("0123456789abcdef0123456789abcdef"));
  });

  it("refuses every code for an account that has no app, whose second proof is another, or is off, and for no account, and reads no secret", async () => {
    for (const held of [
      null,
      account({ twoFactor: undefined, authenticatorSecret: undefined }),
      account({ twoFactor: { method: "email", enabled: true } }),
      account({ twoFactor: { enabled: false } }),
    ])
      for (const sent of [appCode(step), recoveryCode])
        isWrong(await thrownBy(sent, { aggregateFn: stores({ held }) }));
    expect(decrypt).to.not.have.been.called;
  });

  it("confirms a secret that is waiting: the event makes it the account's and turns the second proof on, with ten recovery codes answered plain and kept as digests", async () => {
    const waiting = account({
      twoFactor: undefined,
      authenticatorSecret: undefined,
      recoveryCodes: undefined,
      totpStep: undefined,
      authenticatorPending: "some-encrypted-pending-secret",
    });

    const {
      response: { number, proof, recoveryCodes },
    } = await run(appCode(step), {
      options: { purpose: "confirm" },
      aggregateFn: stores({ held: waiting }),
    });

    expect(number).to.equal(7);
    expect(decrypt.firstCall.args[0].message).to.equal(
      "some-encrypted-pending-secret"
    );
    expect(recoveryCodes).to.have.length(10);
    expect(new Set(recoveryCodes).size).to.equal(10);
    for (const code of recoveryCodes) expect(code).to.match(/^[0-9a-f]{32}$/);
    expect(proof.action).to.equal("enable-authenticator");
    const { recoveryCodes: digests, ...rest } = proof.payload;
    expect(rest).to.deep.equal({
      twoFactor: { method: "app", enabled: true },
      authenticatorSecret: "some-encrypted-pending-secret",
      totpStep: step,
    });
    expect(digests).to.deep.equal(
      recoveryCodes.map((code, index) => kept(code, digests[index].split(":")[0]))
    );
    // Each has a salt of its own, and no code is in what is kept.
    expect(new Set(digests.map((digest) => digest.split(":")[0])).size).to.equal(10);
    for (const code of recoveryCodes) expect(JSON.stringify(proof)).to.not.include(code);
  });

  it("confirms nothing with a recovery code, or for an account with no secret waiting", async () => {
    const waiting = account({ authenticatorPending: "some-encrypted-pending-secret" });
    isWrong(
      await thrownBy(recoveryCode, {
        options: { purpose: "confirm" },
        aggregateFn: stores({ held: waiting }),
      })
    );
    isWrong(await thrownBy(appCode(step), { options: { purpose: "confirm" } }));
  });

  it("makes new recovery codes for a code of the app, and none for a recovery code", async () => {
    const {
      response: { proof, recoveryCodes },
    } = await run(appCode(step), { options: { purpose: "regenerate" } });

    expect(proof.action).to.equal("regenerate-recovery-codes");
    expect(proof.payload.totpStep).to.equal(step);
    expect(proof.payload.recoveryCodes).to.have.length(10);
    expect(recoveryCodes).to.have.length(10);
    isWrong(await thrownBy(recoveryCode, { options: { purpose: "regenerate" } }));
  });

  it("counts a try when asked to, numbered on a root worked out from the account's, before the code is compared", async () => {
    const order = [];
    reads = async () => (order.push("read"), secret.toString("hex"));
    const logEventsFn = fake(async () => order.push("count"));

    await run(appCode(step), { options: { counted: true }, logEventsFn });

    expect(order).to.deep.equal(["count", "read"]);
    const [[event]] = logEventsFn.firstCall.args;
    expect(event).to.deep.equal({
      root: event.root,
      action: "request",
      correctNumber: 0,
      payload: { requested: new Date(now).toISOString(), requestId: "some-request-id" },
    });
    expect(event.root).to.match(/^[0-9a-f-]{36}$/);
    expect(event.root).to.not.equal(accountRoot);
    // Not asked to, it counts nothing.
    const uncounted = fake.resolves();
    await run(appCode(step), { logEventsFn: uncounted });
    expect(uncounted).to.not.have.been.called;

    // Confirming a waiting secret uses its own count bucket so setup retries
    // do not consume the post-enrolment authenticator attempt budget.
    const confirmEvents = fake.resolves();
    const waiting = account({
      twoFactor: undefined,
      authenticatorSecret: undefined,
      recoveryCodes: undefined,
      totpStep: undefined,
      authenticatorPending: "some-encrypted-pending-secret",
    });
    await run(appCode(step), {
      options: { purpose: "confirm", counted: true },
      aggregateFn: stores({ held: waiting }),
      logEventsFn: confirmEvents,
    });
    expect(confirmEvents.firstCall.args[0][0].root).to.not.equal(event.root);
  });

  it("refuses the sixth counted try in fifteen minutes, right code or wrong, and counts and reads nothing", async () => {
    const logEventsFn = fake.resolves();
    const count = {
      lastEventNumber: 7,
      state: { requests: [1, 2, 3, 4, 5].map(minutesAgo) },
    };

    const error = await thrownBy(appCode(step), {
      options: { counted: true },
      aggregateFn: stores({ count }),
      logEventsFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "requests" });
    expect(logEventsFn).to.not.have.been.called;
    expect(decrypt).to.not.have.been.called;
    // A try older than the window is not counted.
    count.state.requests[0] = minutesAgo(16);
    expect(
      await thrownBy(appCode(step), {
        options: { counted: true },
        aggregateFn: stores({ count }),
      })
    ).to.be.undefined;
  });

  it("reads and checks a count again when its number is taken, until it is written", async () => {
    let taken = 2;
    const logEventsFn = fake(async () => {
      if (taken-- > 0) throw stale();
    });

    await run(appCode(step), { options: { counted: true }, logEventsFn });

    expect(logEventsFn).to.have.callCount(3);
  });

  it("refuses a request that names no account", async () => {
    const error = await thrownBy(appCode(step), { options: { account: undefined } });
    expect(error.statusCode).to.equal(400);
  });

  it("passes on a failure to read the secret as it is, with no secret and no code in it", async () => {
    const failure = new Error("The key could not be used.");
    reads = async () => {
      throw failure;
    };
    const code = appCode(step);

    const error = await thrownBy(code);

    expect(error).to.equal(failure);
    expect(JSON.stringify([error.message, error])).to.not.include(code);
  });
});
