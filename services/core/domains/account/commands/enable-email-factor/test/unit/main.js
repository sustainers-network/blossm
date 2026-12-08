import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const service = "some-service";
const network = "some.network";
const project = "some-project";
const accountRoot = "some-account-root";
const context = { account: { root: accountRoot, service, network } };
const challenge = { root: "some-challenge-root", service, network };
// A username account with an address, as the store holds it.
const withEmail = {
  root: accountRoot,
  lastEventNumber: 3,
  state: {
    username: "some-username",
    password: "some-hash",
    outcome: "registered",
    emailEncrypted: "some-encrypted-email",
    emailClaim: { root: "some-claim-root", service, network },
  },
};
const issued = {
  body: {
    _tokens: [{ type: "challenge", value: "some-challenge-token" }],
    receipt: { challenge },
  },
  statusCode: 202,
};

process.env.SERVICE = service;
process.env.NETWORK = network;
process.env.GCP_PROJECT = project;

// The real error dependencies are used so a wrong export name fails here.
const thrownBy = async (args) => {
  try {
    await main({ context, aggregateFn: fake.resolves(withEmail), ...args });
  } catch (e) {
    return e;
  }
};

describe("Command handler unit tests", () => {
  let decrypt;
  beforeEach(() => {
    decrypt = fake.resolves("some@email.com");
    replace(deps, "decrypt", decrypt);
  });
  afterEach(() => {
    restore();
  });

  it("has a code mailed to the account's address that carries the event turning the second proof on, on the account's next number, and turns nothing on itself", async () => {
    const aggregateFn = fake.resolves(withEmail);
    const commandFn = fake.resolves(issued);

    const result = await main({ context, aggregateFn, commandFn });

    expect(aggregateFn).to.have.been.calledOnceWith(accountRoot);
    expect(decrypt).to.have.been.calledOnceWith({
      message: "some-encrypted-email",
      key: "address",
      ring: "email",
      location: "global",
      project,
    });
    expect(commandFn).to.have.been.calledOnceWith({
      name: "issue",
      domain: "challenge",
      payload: { email: "some@email.com" },
      options: {
        purpose: "email-factor",
        events: [
          {
            domain: "account",
            service,
            action: "enable-two-factor",
            root: accountRoot,
            correctNumber: 4,
            payload: { twoFactor: { method: "email", enabled: true } },
          },
        ],
      },
    });
    // No events of its own, and the address is never answered.
    expect(result).to.deep.equal({
      response: { receipt: { challenge } },
      statusCode: 202,
      tokens: issued.body._tokens,
    });
    expect(JSON.stringify(result)).to.not.include("some@email.com");
  });

  it("refuses an account that has no username with 400, and reads no address", async () => {
    const commandFn = fake();
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        lastEventNumber: 0,
        state: {
          emailHmac: "some-hmac",
          emailEncrypted: "some-encrypted-email",
          account: {},
          principal: {},
        },
      }),
      commandFn,
    });

    expect(error.statusCode).to.equal(400);
    expect(error.toJSON().info).to.deep.equal({ reason: "no-username" });
    expect(decrypt).to.not.have.been.called;
    expect(commandFn).to.not.have.been.called;
  });

  it("refuses an account that has no email with 409, and asks for no code", async () => {
    const commandFn = fake();
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        lastEventNumber: 1,
        state: { username: "some-username", outcome: "registered" },
      }),
      commandFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "no-email" });
    expect(decrypt).to.not.have.been.called;
    expect(commandFn).to.not.have.been.called;
  });

  it("refuses an account that asks for a second proof already with 409, and asks for no code", async () => {
    const commandFn = fake();
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        ...withEmail,
        state: {
          ...withEmail.state,
          twoFactor: { method: "email", enabled: true },
        },
      }),
      commandFn,
    });

    expect(error.statusCode).to.equal(409);
    expect(error.toJSON().info).to.deep.equal({ reason: "two-factor-enabled" });
    expect(decrypt).to.not.have.been.called;
    expect(commandFn).to.not.have.been.called;
  });

  it("asks again for an account whose second proof was turned off", async () => {
    const commandFn = fake.resolves(issued);
    const error = await thrownBy({
      aggregateFn: fake.resolves({
        ...withEmail,
        state: { ...withEmail.state, twoFactor: { enabled: false } },
      }),
      commandFn,
    });

    expect(error).to.equal(undefined);
    expect(commandFn).to.have.been.calledOnce;
  });

  it("passes on whatever the challenge is refused with", async () => {
    const refused = Object.assign(new Error("Too many."), { statusCode: 409 });

    expect(await thrownBy({ commandFn: fake.rejects(refused) })).to.equal(refused);
  });
});
