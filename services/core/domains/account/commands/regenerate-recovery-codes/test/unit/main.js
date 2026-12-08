import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, fake } from "sinon";

import main from "../../main.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const accountRoot = "some-account-root";
const context = { account: { root: accountRoot, service: "other-service", network: "other.network" } };
const payload = { code: "123456" };
const recoveryCodes = ["some-recovery-code", "some-other-recovery-code"];
const proof = { action: "ACTION", payload: { some: "payload" } };
const verified = { body: { number: 5, proof, recoveryCodes } };
// What the account holds when the command goes on.
const GOOD = { twoFactor: { method: "app", enabled: true } };
const account = (state) => ({ root: accountRoot, lastEventNumber: 2, state });

process.env.SERVICE = service;
process.env.NETWORK = network;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (args) => {
  try {
    await main({
      payload,
      context,
      aggregateFn: fake.resolves(account(GOOD)),
      commandFn: fake.resolves(verified),
      ...args,
    });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  afterEach(() => {
    restore();
  });

  it("has the try counted and the code checked, writes the event it is answered at the number it is answered, and answers the new recovery codes", async () => {
    const commandFn = fake.resolves(verified);

    const result = await main({
      payload,
      context,
      aggregateFn: fake.resolves(account(GOOD)),
      commandFn,
    });

    expect(commandFn).to.have.been.calledOnceWith({
      domain: "account",
      name: "verify-authenticator",
      payload: { code: "123456" },
      options: { account: accountRoot, purpose: "regenerate", counted: true },
    });
    expect(result).to.deep.equal({
      events: [{ ...proof, root: accountRoot, correctNumber: 5 }],
      response: {
        recoveryCodes,
        receipt: { account: { root: accountRoot, service, network } },
      },
    });
    // The recovery codes are in the answer only.
    expect(JSON.stringify(result.events)).to.not.include("some-recovery-code");
  });

  it("refuses an account with no app, whose second proof is a mailed code, or is off, and checks no code", async () => {
    const commandFn = fake.resolves(verified);
    for (const twoFactor of [
      undefined,
      { method: "email", enabled: true },
      { enabled: false },
    ]) {
      const error = await thrownBy({
        aggregateFn: fake.resolves(account({ twoFactor })),
        commandFn,
      });
      expect(error.statusCode).to.equal(409);
      expect(error.toJSON().info).to.deep.equal({ reason: "no-authenticator" });
    }
    expect(commandFn).to.not.have.been.called;
  });

  it("passes on what a wrong code is refused with, and writes nothing", async () => {
    const refusal = Object.assign(new Error("This code is wrong."), { statusCode: 409 });
    expect(await thrownBy({ commandFn: fake.rejects(refusal) })).to.equal(refusal);
  });
});
