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

const alertCopy = (domain, action, network) => {
  if (domain === "session" && action === "compromise") {
    return {
      subject: `Security alert: session terminated on ${network}`,
      message:
        `We detected reuse of a previously rotated refresh token for your account on ${network}.\n\n` +
        "That session has been permanently terminated. If this wasn't you, reset your password and review your active sessions.",
    };
  }
  switch (action) {
    case "set-password":
      return {
        subject: `Security alert: password changed on ${network}`,
        message:
          `Your password on ${network} was changed and other active sessions were signed out.\n\n` +
          "If you didn't make this change, recover your password immediately.",
      };
    case "enable-authenticator":
      return {
        subject: `Security alert: authenticator app enabled on ${network}`,
        message:
          `An authenticator app was enabled as two-factor authentication for your account on ${network}, and other active sessions were signed out.\n\n` +
          "If you didn't make this change, recover your account immediately.",
      };
    case "enable-two-factor":
      return {
        subject: `Security alert: email two-factor authentication enabled on ${network}`,
        message:
          `Email two-factor authentication was enabled for your account on ${network}, and other active sessions were signed out.\n\n` +
          "If you didn't make this change, recover your account immediately.",
      };
    case "disable-two-factor":
      return {
        subject: `Security alert: two-factor authentication disabled on ${network}`,
        message:
          `Two-factor authentication was turned off for your account on ${network}, and other active sessions were signed out.\n\n` +
          "If you didn't make this change, change your password and re-enable two-factor authentication immediately.",
      };
    case "use-recovery-code":
      return {
        subject: `Security alert: recovery code used on ${network}`,
        message:
          `A two-factor recovery code was used to sign in to your account on ${network}.\n\n` +
          "If this wasn't you, change your password and regenerate your recovery codes immediately.",
      };
    case "regenerate-recovery-codes":
      return {
        subject: `Security alert: recovery codes regenerated on ${network}`,
        message:
          `Your two-factor recovery codes on ${network} were replaced and other active sessions were signed out.\n\n` +
          "If you didn't make this change, recover your account immediately.",
      };
    case "set-email":
      return {
        subject: `Security alert: email address added on ${network}`,
        message:
          `This email address was added to an account on ${network}.\n\n` +
          "If you didn't make this change, review your account security settings.",
      };
    default:
      return null;
  }
};

// Runs because a security-sensitive account or session event was saved, never
// for a direct HTTP request. `operation.source` is that stored event and
// `operation.id` its hash.
export default async ({ operation, context = {}, aggregateFn }) => {
  if (!operation)
    throw deps.badRequestError.message(
      "This command only runs for a saved security event.",
    );

  const done = (outcome) => ({
    events: [
      {
        action: "complete",
        root: operation.id,
        correctNumber: 0,
        // Never record the recipient address, subject, body, or SMTP response.
        payload: { source: operation.id, outcome },
      },
    ],
  });

  const { domain, service, action, root } = operation.source?.headers || {};
  const network =
    context.network ||
    operation.source?.headers?.network ||
    process.env.NETWORK ||
    "blossm.network";

  const copy = alertCopy(domain, action, network);
  if (!copy || !root) return done("ignored");

  // Resolve the account's encrypted email address. For a session compromise
  // event, look up the session first to find its account reference.
  let emailEncrypted = operation.source?.payload?.emailEncrypted;
  if (!emailEncrypted) {
    let accountRef;
    if (domain === "account") {
      accountRef = { root, service: service || "core" };
    } else if (domain === "session") {
      const sessionAggregate = await aggregateFn(root, {
        domain: "session",
        service: service || "core",
        notFoundThrows: false,
      });
      if (sessionAggregate?.state?.account?.root) {
        accountRef = sessionAggregate.state.account;
      }
    }
    if (accountRef) {
      const accountAggregate = await aggregateFn(accountRef.root, {
        domain: "account",
        service: accountRef.service || "core",
        ...(accountRef.network && { network: accountRef.network }),
        notFoundThrows: false,
      });
      emailEncrypted = accountAggregate?.state?.emailEncrypted;
    }
  }

  if (!emailEncrypted) return done("no-email");

  const to = await deps.decrypt({
    message: emailEncrypted,
    key: "address",
    ring: "email",
    location: "global",
    project: process.env.GCP_PROJECT,
  });

  try {
    const isLocal = process.env.NODE_ENV == "local";
    const mailDomain = isLocal
      ? network
      : process.env.MAIL_DOMAIN || process.env.NETWORK || "blossm.network";

    let transporter;
    if (!isLocal) {
      const smtpPassword = await deps.secret("mailgun-smtp-password");
      const key = `${mailDomain}\0${smtpPassword}`;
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
            user: `authenticator@${mailDomain}`,
            pass: smtpPassword,
          },
        });
        await fresh.verify();
        cachedTransport = fresh;
        cachedKey = key;
      }
      transporter = cachedTransport;
    } else {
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
      from: `"${network}" <security@${mailDomain}>`,
      to,
      subject: copy.subject,
      text: copy.message,
    });
  } catch (error) {
    resetTransport();
    throw Object.assign(new Error("The security alert mail was not sent."), {
      code: error.code,
    });
  }

  return done("accepted");
};
