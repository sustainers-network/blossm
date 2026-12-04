import deps from "./deps.js";

export default async ({ payload, context, generateRootFn }) => {
  const root = generateRootFn();

  let options;
  // The domain mail is sent from. A relay only takes mail for its own domains.
  let domain = context.network;

  if (process.env.NODE_ENV != "local") {
    // Deployed, mail goes through the SMTP relay named in blossm.yaml.
    domain = process.env.SMTP_FROM_DOMAIN;
    options = {
      host: process.env.SMTP_HOST,
      port: 465,
      secure: true,
      auth: {
        user: process.env.SMTP_USER,
        pass: await deps.secret("smtp-password"),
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
    throw new Error(`Email configuration error: ${error.message}`);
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
