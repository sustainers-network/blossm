import * as chai from "chai";
import sinonChai from "sinon-chai";
import { restore, replace, fake } from "sinon";
import { run } from "@blossm/command-event";

import main, { resetTransport } from "../../main.js";
import deps from "../../deps.js";

chai.use(sinonChai);
const { expect } = chai;

const from = "some-from";
const to = "some-to@some-address.com";
const subject = "some-subject";
const message = "123456 is some-message";
const delivery = "some-encrypted-delivery";
const envelope = JSON.stringify({ from, to, subject, message });

const secret = "some-secret";
const project = "some-project";

process.env.NAME = "send-auth-code";
process.env.DOMAIN = "email";
process.env.SERVICE = "comms";
process.env.NETWORK = "some-network";
process.env.GCP_PROJECT = project;

const contextNetwork = "some-context-network";
const context = {
  network: contextNetwork,
};

// The saved `issue` event the command runs for, and its hash.
const id = "some-issue-event-hash";
const source = {
  hash: id,
  headers: {
    root: "some-challenge-root",
    action: "issue",
    domain: "challenge",
    service: "core",
  },
  payload: { code: "some-hashed-code", delivery },
  context,
};
const rule = "issue.challenge.core";
const operation = { id, rule, source };

const complete = {
  events: [
    {
      action: "complete",
      root: id,
      correctNumber: 0,
      payload: { source: id, outcome: "accepted" },
    },
  ],
};

// A mail server that takes the mail, and the decrypted delivery.
const stub = ({
  verify = fake.resolves(true),
  sendMail = fake.resolves("some-info"),
  decrypted = envelope,
} = {}) => {
  const decrypt = fake.resolves(decrypted);
  replace(deps, "decrypt", decrypt);
  const secretFake = fake.resolves(secret);
  replace(deps, "secret", secretFake);
  const createTransport = fake.returns({ verify, sendMail });
  const createTestAccount = fake.resolves({
    smtp: { host: "some-host", port: "some-port", secure: "some-secure" },
    user: "some-user",
    pass: "some-pass",
  });
  replace(deps, "nodemailer", { createTransport, createTestAccount });
  return { decrypt, secretFake, createTransport, verify, sendMail };
};

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

// Everything an error carries, as a logger that prints all of it would see.
const everything = (error) =>
  JSON.stringify(
    Object.fromEntries(
      [...Object.getOwnPropertyNames(error), "name"].map((key) => [
        key,
        `${error[key]}`,
      ])
    )
  );

describe("Command handler unit tests", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "not-local";
    delete process.env.MAIL_DOMAIN;
    resetTransport();
  });
  afterEach(() => {
    resetTransport();
    delete process.env.MAIL_DOMAIN;
    restore();
  });
  it("sends the mail saved in the issue event and answers one completion", async () => {
    const { decrypt, secretFake, createTransport, verify, sendMail } = stub();

    const result = await main({ operation, context });

    expect(result).to.deep.equal(complete);
    // The completion holds no address, code or answer of the mail server.
    for (const text of [to, message, "some-info"])
      expect(JSON.stringify(result)).to.not.include(text);

    expect(decrypt).to.have.been.calledOnceWith({
      message: delivery,
      key: "address",
      ring: "email",
      location: "global",
      project,
    });
    expect(secretFake).to.have.been.calledWith("mailgun-smtp-password");
    expect(createTransport).to.have.been.calledWith({
      pool: true,
      maxConnections: 5,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
      host: "smtp.mailgun.org",
      port: 465,
      secure: true,
      auth: {
        user: "authenticator@some-network",
        pass: secret,
      },
    });
    expect(verify).to.have.been.calledOnce;
    expect(sendMail).to.have.been.calledOnceWith({
      from: `"${contextNetwork}" <${from}@some-network>`,
      to,
      subject,
      text: message,
    });

    // A second send reuses the pooled transport without re-verifying.
    await main({ operation, context });
    expect(createTransport).to.have.been.calledOnce;
    expect(verify).to.have.been.calledOnce;
    expect(sendMail).to.have.been.calledTwice;
  });
  it("uses MAIL_DOMAIN when configured", async () => {
    process.env.MAIL_DOMAIN = "mail.example.org";
    const { createTransport, sendMail } = stub();

    await main({ operation, context });

    expect(createTransport.firstCall.args[0].auth.user).to.equal(
      "authenticator@mail.example.org"
    );
    expect(sendMail.firstCall.args[0].from).to.equal(
      `"${contextNetwork}" <${from}@mail.example.org>`
    );
  });
  it("sends through a test account in local env", async () => {
    const { createTransport, sendMail } = stub();

    process.env.NODE_ENV = "local";
    const result = await main({ operation, context });

    expect(result).to.deep.equal(complete);
    expect(createTransport).to.have.been.calledWith({
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
      host: "some-host",
      port: "some-port",
      secure: "some-secure",
      auth: {
        user: "some-user",
        pass: "some-pass",
      },
    });
    expect(sendMail).to.have.been.calledOnceWith({
      from: `"${contextNetwork}" <${from}@${contextNetwork}>`,
      to,
      subject,
      text: message,
    });
  });
  it("sends under its own network's name for a challenge whose context has none", async () => {
    const { sendMail } = stub();

    await main({ operation, context: {} });

    expect(sendMail.firstCall.args[0].from).to.equal(
      `"some-network" <${from}@some-network>`
    );
  });
  it("sends nothing for a challenge issued with no delivery, decrypts nothing, and answers a completion that says so", async () => {
    const { decrypt, createTransport } = stub();

    const result = await main({
      operation: {
        ...operation,
        source: { ...source, payload: { code: "some-hashed-code" } },
      },
      context,
    });

    expect(decrypt).to.not.have.been.called;
    expect(createTransport).to.not.have.been.called;
    expect(result).to.deep.equal({
      events: [
        {
          action: "complete",
          root: id,
          correctNumber: 0,
          payload: { source: id, outcome: "no-delivery" },
        },
      ],
    });
  });
  it("sends nothing for a request, which names no saved issue event", async () => {
    const { decrypt, sendMail } = stub();

    const error = await thrownBy(() =>
      main({ payload: { from, to, subject, message }, context })
    );

    expect(error.statusCode).to.equal(400);
    expect(decrypt).to.not.have.been.called;
    expect(sendMail).to.not.have.been.called;
  });
  it("fails before sending if the transport can't be verified, with the mail server's code only", async () => {
    const { sendMail } = stub({
      verify: fake.rejects(
        Object.assign(new Error("some-error"), { code: "EAUTH" })
      ),
    });

    const error = await thrownBy(() => main({ operation, context }));

    expect(error.message).to.equal("The mail was not sent.");
    expect(error.code).to.equal("EAUTH");
    expect(error.cause).to.be.undefined;
    expect(sendMail).to.not.have.been.called;
  });
  it("keeps the address, the code and the mail server's answer out of a failed send's error", async () => {
    stub({
      // As nodemailer rejects a refused recipient.
      sendMail: fake.rejects(
        Object.assign(
          new Error(`Can't send mail - all recipients were rejected: 550 <${to}>`),
          {
            code: "EENVELOPE",
            response: `550 5.1.1 <${to}>: Recipient address rejected`,
            rejected: [to],
            command: "RCPT TO",
          }
        )
      ),
    });

    const error = await thrownBy(() => main({ operation, context }));

    expect(error.message).to.equal("The mail was not sent.");
    expect(error.code).to.equal("EENVELOPE");
    for (const text of [to, message, "550", "RCPT"])
      expect(everything(error)).to.not.include(text);
  });
  it("keeps a delivery that can't be read out of the error", async () => {
    const { sendMail } = stub({ decrypted: `${to} is not JSON` });

    const error = await thrownBy(() => main({ operation, context }));

    expect(error.message).to.equal("The mail was not sent.");
    expect(everything(error)).to.not.include(to);
    expect(sendMail).to.not.have.been.called;
  });

  // The command as the runtime runs it for a notice: @blossm/command-event
  // looks for the stored completion first, and stores the returned event as
  // the step `complete`.
  describe("run for a notice", () => {
    // An event store that keeps a step once.
    const store = ({ commitStepFn } = {}) => {
      const steps = new Map();
      const commit = fake(async ({ step, eventData }) => {
        if (!steps.has(step))
          steps.set(
            step,
            eventData.map(({ event }) => ({ ...event, hash: "some-hash" }))
          );
        return { events: steps.get(step) };
      });
      const none = () => () => undefined;
      return {
        commit,
        runEvent: run({
          mainFn: main,
          rules: [{ id: rule, ...source.headers }],
          readStepFn: async ({ step }) => steps.get(step) || [],
          commitStepFn: commitStepFn ? commitStepFn(commit) : commit,
          aggregateFn: none,
          queryAggregatesFn: none,
          readFactFn: none,
          streamFactFn: none,
          countFn: none,
          commandFn: none,
        }),
      };
    };

    it("stores the completion in comms.email, with nothing of the mail in it", async () => {
      const { sendMail } = stub();
      const { runEvent, commit } = store();

      const completion = await runEvent({ rule, event: source });

      expect(sendMail).to.have.been.calledOnce;
      expect(commit).to.have.been.calledOnce;
      const { domain, service, step, operation, eventData } =
        commit.firstCall.args[0];
      expect({ domain, service, step, operation }).to.deep.equal({
        domain: "email",
        service: "comms",
        step: "complete",
        operation: id,
      });
      expect(eventData[0].number).to.equal(0);
      expect(completion.headers.root).to.equal(id);
      expect(completion.payload).to.deep.equal({
        source: id,
        outcome: "accepted",
      });
      for (const text of [to, message, delivery, "some-info"])
        expect(JSON.stringify(commit.firstCall.args[0].eventData)).to.not.include(
          text
        );
    });
    it("doesn't send again for a notice whose completion is stored", async () => {
      const { sendMail, decrypt } = stub();
      const { runEvent } = store();

      const first = await runEvent({ rule, event: source });
      const [second, third] = await Promise.all([
        runEvent({ rule, event: source }),
        runEvent({ rule, event: source }),
      ]);

      expect(second).to.deep.equal(first);
      expect(third).to.deep.equal(first);
      expect(sendMail).to.have.been.calledOnce;
      expect(decrypt).to.have.been.calledOnce;
    });
    // The known limit, see services/core/RISKS.md (Challenge): the mail server
    // took the mail and the run stopped before the completion was stored.
    it("sends the same mail again when the completion was not stored", async () => {
      const { sendMail } = stub();
      let lost = false;
      const { runEvent } = store({
        commitStepFn: (commit) => async (step) => {
          if (!lost) {
            lost = true;
            throw new Error("the store was not reached");
          }
          return commit(step);
        },
      });

      const error = await thrownBy(() => runEvent({ rule, event: source }));
      expect(error.message).to.equal("the store was not reached");
      expect(sendMail).to.have.been.calledOnce;

      const completion = await runEvent({ rule, event: source });

      expect(completion.payload).to.deep.equal({
        source: id,
        outcome: "accepted",
      });
      expect(sendMail).to.have.been.calledTwice;
      // Both copies are the same mail, with the same code.
      expect(sendMail.secondCall.args).to.deep.equal(sendMail.firstCall.args);
    });
    it("is sent the notice again when the mail server fails, having stored nothing", async () => {
      stub({
        sendMail: fake.rejects(
          Object.assign(new Error(`rejected <${to}>`), { code: "ECONNECTION" })
        ),
      });
      const { runEvent, commit } = store();

      const error = await thrownBy(() => runEvent({ rule, event: source }));

      // No 400 or 409, so the route answers 503 and Pub/Sub sends it again.
      expect(error.statusCode).to.be.undefined;
      expect(error.code).to.equal("ECONNECTION");
      expect(commit).to.not.have.been.called;
    });
  });
});
