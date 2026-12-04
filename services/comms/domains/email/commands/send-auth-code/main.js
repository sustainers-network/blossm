import deps from "./deps.js";

export default async ({ payload, context, generateRootFn }) => {
  const root = generateRootFn();

  let options;
  // Mail is sent from the domain verified with Mailgun, whatever the caller's
  // network: mail from any other domain fails the receiver's sender checks.
  let domain = context.network;

  if (process.env.NODE_ENV != "local") {
    domain = "blossm.network";
    // For production, use Mailgun
    const mailgunApiKey = await deps.secret("railgun-authenticator-password");
    
    options = {
      host: "smtp.mailgun.org",
      port: 465,
      secure: true,
      auth: {
        user: `authenticator@${domain}`,
        pass: mailgunApiKey,
      },
    };
  } else {
    // For local development, use Ethereal test account
    const testAccount = await deps.nodemailer.createTestAccount();

    options = {
      host: testAccount.smtp.host,
      port: testAccount.smtp.port,
      secure: testAccount.smtp.secure,
      auth: {
        user: testAccount.user,
        pass: testAccount.pass,
      },
    };
  }

  const transporter = deps.nodemailer.createTransport(options);

  // Verify connection configuration
  try {
    await transporter.verify();
  } catch (error) {
    // The cause carries the mail server's own code into the log.
    throw new Error(`Email configuration error: ${error.message}`, {
      cause: error,
    });
  }

  const [info, encryptedTo] = await Promise.all([
    transporter.sendMail({
      from: `"${context.network}" <${payload.from}@${domain}>`,
      to: payload.to,
      subject: payload.subject,
      text: payload.message,
    }),
    deps.encrypt({
      message: payload.to,
      key: "address",
      ring: "email",
      location: "global",
      project: process.env.GCP_PROJECT,
      format: "base64",
    })
  ]);

  return {
    events: [
      {
        action: "send-auth-code",
        // Only what is needed to audit that a mail was sent. The subject and
        // message carry the login code and must not be stored.
        payload: {
          from: payload.from,
          to: encryptedTo,
        },
        root,
      },
    ],
    response: {
      info,
      receipt: {
        email: {
          root,
          service: process.env.SERVICE,
          network: process.env.NETWORK,
        },
      },
    },
  };
};
