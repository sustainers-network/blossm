import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";

import main, { resetTransport } from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

process.env.GCP_PROJECT = "some-project";
process.env.NETWORK = "blossm.network";

describe("Command handler unit tests", () => {
  beforeEach(() => {
    resetTransport();
    delete process.env.MAIL_DOMAIN;
    delete process.env.NODE_ENV;
  });
  afterEach(() => {
    resetTransport();
    delete process.env.MAIL_DOMAIN;
    delete process.env.NODE_ENV;
    restore();
  });

  it("refuses direct HTTP calls without an event operation", async () => {
    let err;
    try {
      await main({ context: {} });
    } catch (e) {
      err = e;
    }
    expect(err.statusCode).to.equal(400);
  });

  it("sends a security alert for account credential changes via pooled Mailgun SMTP", async () => {
    const verify = fake.resolves();
    const sendMail = fake.resolves();
    const createTransport = fake.returns({ verify, sendMail, close: fake() });
    replace(deps, "nodemailer", { createTransport });
    replace(deps, "secret", fake.resolves("smtp-secret"));
    replace(deps, "decrypt", fake.resolves("user@example.com"));

    const aggregateFn = fake.resolves({
      state: { emailEncrypted: "cipher-email" },
    });

    const result = await main({
      operation: {
        id: "evt-hash-1",
        source: {
          headers: {
            domain: "account",
            service: "core",
            action: "set-password",
            root: "acc-1",
          },
          payload: { password: "hash" },
        },
      },
      context: { network: "app.example" },
      aggregateFn,
    });

    expect(aggregateFn).to.have.been.calledOnceWith("acc-1", {
      domain: "account",
      service: "core",
      notFoundThrows: false,
    });
    expect(createTransport).to.have.been.calledOnce;
    expect(createTransport.firstCall.args[0]).to.include({
      pool: true,
      host: "smtp.mailgun.org",
      port: 465,
      secure: true,
    });
    expect(sendMail).to.have.been.calledOnce;
    expect(sendMail.firstCall.args[0].to).to.equal("user@example.com");
    expect(sendMail.firstCall.args[0].subject).to.include("password changed");
    expect(sendMail.firstCall.args[0].from).to.equal(
      '"app.example" <security@blossm.network>',
    );
    expect(result).to.deep.equal({
      events: [
        {
          action: "complete",
          root: "evt-hash-1",
          correctNumber: 0,
          payload: { source: "evt-hash-1", outcome: "accepted" },
        },
      ],
    });
  });

  it("resolves account email through session aggregate for session.compromise alerts", async () => {
    const sendMail = fake.resolves();
    replace(deps, "nodemailer", {
      createTransport: fake.returns({
        verify: fake.resolves(),
        sendMail,
        close: fake(),
      }),
    });
    replace(deps, "secret", fake.resolves("smtp-secret"));
    replace(deps, "decrypt", fake.resolves("owner@example.com"));

    const aggregateFn = fake(async (root, opts) => {
      if (opts.domain === "session") {
        return {
          state: {
            account: { root: "acc-9", service: "core", network: "blossm.network" },
          },
        };
      }
      return { state: { emailEncrypted: "cipher-owner" } };
    });

    const result = await main({
      operation: {
        id: "evt-hash-comp",
        source: {
          headers: {
            domain: "session",
            service: "core",
            action: "compromise",
            root: "sess-9",
          },
        },
      },
      context: { network: "blossm.network" },
      aggregateFn,
    });

    expect(sendMail).to.have.been.calledOnce;
    expect(sendMail.firstCall.args[0].to).to.equal("owner@example.com");
    expect(sendMail.firstCall.args[0].subject).to.include("session terminated");
    expect(result.events[0].payload.outcome).to.equal("accepted");
  });

  it("records no-email without decrypting or sending when the account has no email", async () => {
    const decryptFake = fake();
    const secretFake = fake();
    replace(deps, "decrypt", decryptFake);
    replace(deps, "secret", secretFake);

    const result = await main({
      operation: {
        id: "evt-hash-no-email",
        source: {
          headers: {
            domain: "account",
            service: "core",
            action: "disable-two-factor",
            root: "acc-2",
          },
        },
      },
      context: { network: "blossm.network" },
      aggregateFn: fake.resolves({ state: { username: "alice" } }),
    });

    expect(decryptFake).to.not.have.been.called;
    expect(secretFake).to.not.have.been.called;
    expect(result.events[0].payload).to.deep.equal({
      source: "evt-hash-no-email",
      outcome: "no-email",
    });
  });

  it("uses Ethereal in NODE_ENV=local and redacts SMTP errors", async () => {
    process.env.NODE_ENV = "local";
    const sendMail = fake.rejects(
      Object.assign(new Error("550 user@example.com rejected"), {
        code: "EENVELOPE",
      }),
    );
    replace(deps, "nodemailer", {
      createTestAccount: fake.resolves({
        user: "eth",
        pass: "pass",
        smtp: { host: "smtp.ethereal.email", port: 587, secure: false },
      }),
      createTransport: fake.returns({
        verify: fake.resolves(),
        sendMail,
      }),
    });
    replace(deps, "decrypt", fake.resolves("user@example.com"));

    let err;
    try {
      await main({
        operation: {
          id: "evt-hash-fail",
          source: {
            headers: {
              domain: "account",
              service: "core",
              action: "use-recovery-code",
              root: "acc-3",
            },
          },
        },
        context: { network: "local.network" },
        aggregateFn: fake.resolves({ state: { emailEncrypted: "cipher" } }),
      });
    } catch (e) {
      err = e;
    }

    expect(err.message).to.equal("The security alert mail was not sent.");
    expect(err.message).to.not.include("user@example.com");
    expect(err.code).to.equal("EENVELOPE");
  });
});
