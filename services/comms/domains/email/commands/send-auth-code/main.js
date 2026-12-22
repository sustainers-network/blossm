import deps from "./deps.js";

const SMTP_TIMEOUT_MS = 10 * 1000;
const SMTP_MAX_CONNECTIONS = 5;

let cachedTransport;
let cachedKey;

export const resetTransport = () => {
  cachedTransport?.close?.();
  cachedTransport = undefined;
  cachedKey = undefined;
};

// Runs because a challenge's `issue` event was saved, never for a request.
// `operation.source` is that stored event and `operation.id` its hash.
//
// The mail is sent before anything is written, and the one event returned
// records that the work is done. The runtime keeps that event once and does not
// call this again for the same `issue` after it is stored. Nothing is written
// before the send on purpose: a mark left by a run that stopped before the mail
// server was reached would keep the only retry from sending. So a run that
// stops after the mail server took the mail and before the event is stored, or
// two deliveries at the same moment, mail the same code twice.
export default async ({ operation, context }) => {
  if (!operation)
    throw deps.badRequestError.message(
      "This command only runs for a saved challenge."
    );

  const done = (outcome) => ({
    events: [
      {
        action: "complete",
        root: operation.id,
        correctNumber: 0,
        // No address, code or answer of the mail server: only which event the
        // mail was for.
        payload: { source: operation.id, outcome },
      },
    ],
  });

  // A challenge issued with no address is mailed to nobody. That is recorded
  // as how its work ended, so its notice is not sent again.
  const { delivery } = operation.source.payload;
  if (!delivery) return done("no-delivery");

  // What to send was encrypted into the event by `challenge.issue`.
  const envelope = await deps.decrypt({
    message: delivery,
    key: "address",
    ring: "email",
    location: "global",
    project: process.env.GCP_PROJECT,
  });

  try {
    const { from, to, subject, message } = JSON.parse(envelope);

    // The network the mail names, as `challenge.issue` chose and checked it.
    const network = context.network || process.env.NETWORK;
    // Mail is sent from the domain verified with Mailgun (MAIL_DOMAIN when
    // set, otherwise this deployment's NETWORK), whatever the caller's network.
    const isLocal = process.env.NODE_ENV == "local";
    const domain = isLocal
      ? network
      : process.env.MAIL_DOMAIN || process.env.NETWORK || "blossm.network";

    let transporter;
    if (!isLocal) {
      const smtpPassword = await deps.secret("mailgun-smtp-password");
      const key = `${domain}\0${smtpPassword}`;
      if (!cachedTransport || cachedKey !== key) {
        resetTransport();
        const fresh = deps.nodemailer.createTransport({
          pool: true,
          maxConnections: SMTP_MAX_CONNECTIONS,
          connectionTimeout: SMTP_TIMEOUT_MS,
          greetingTimeout: SMTP_TIMEOUT_MS,
          socketTimeout: SMTP_TIMEOUT_MS,
          host: "smtp.mailgun.org",
          port: 465,
          secure: true,
          auth: {
            user: `authenticator@${domain}`,
            pass: smtpPassword,
          },
        });
        await fresh.verify();
        cachedTransport = fresh;
        cachedKey = key;
      }
      transporter = cachedTransport;
    } else {
      // For local development, use Ethereal test account.
      const testAccount = await deps.nodemailer.createTestAccount();
      transporter = deps.nodemailer.createTransport({
        connectionTimeout: SMTP_TIMEOUT_MS,
        greetingTimeout: SMTP_TIMEOUT_MS,
        socketTimeout: SMTP_TIMEOUT_MS,
        host: testAccount.smtp.host,
        port: testAccount.smtp.port,
        secure: testAccount.smtp.secure,
        auth: {
          user: testAccount.user,
          pass: testAccount.pass,
        },
      });
      await transporter.verify();
    }

    await transporter.sendMail({
      from: `"${network}" <${from}@${domain}>`,
      to,
      subject,
      text: message,
    });
  } catch (error) {
    // Drop a pooled transport that failed so the next retry reconnects cleanly.
    resetTransport();
    // A mail server's error can quote the recipient, and a parsing error the
    // text it could not read. Only the error's code goes on, which the runtime
    // logs: never its message or anything else it holds.
    throw Object.assign(new Error("The mail was not sent."), {
      code: error.code,
    });
  }

  return done("accepted");
};
