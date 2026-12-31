import deps from "./deps.js";

// Asks for a second proof to be turned on for the username account in the
// caller's token: from then on a sign-in with its password also needs a code
// mailed to its address, and a sign-in with a code also needs its password.
// Nothing is turned on here: a code is mailed to the address the account
// has, and the event that turns it on is written by `challenge.answer` once
// that code is answered. So it is on only for someone who can read that
// mail now.
export default async ({ context, commandFn, aggregateFn }) => {
  const account = await aggregateFn(context.account.root);

  // An account registered with an email has no password to be the other
  // proof.
  if (!account.state.username)
    throw deps.badRequestError.message("This account has no username.", {
      info: { reason: "no-username" },
    });

  // The code is mailed to the address the account has. `account.add-email`
  // gives it one, and only once its setup has finished.
  if (!account.state.emailClaim)
    throw deps.conflictError.message("This account has no email.", {
      info: { reason: "no-email" },
    });

  if (account.state.twoFactor?.enabled)
    throw deps.conflictError.message(
      "This account already asks for a second proof.",
      { info: { reason: "two-factor-enabled" } }
    );

  const {
    body: {
      _tokens,
      receipt: { challenge },
    },
    statusCode,
  } = await commandFn({
    name: "issue",
    domain: "challenge",
    payload: {
      // The address is kept encrypted, and read here for the one use of
      // handing it to the command that mails the code.
      email: await deps.decrypt({
        message: account.state.emailEncrypted,
        key: "address",
        ring: "email",
        location: "global",
        project: process.env.GCP_PROJECT,
      }),
    },
    options: {
      // What the mail says the code is for.
      purpose: "email-factor",
      events: [
        {
          domain: "account",
          service: process.env.SERVICE,
          action: "enable-two-factor",
          root: account.root,
          // Numbered, so it is written only to the account as it is now: of
          // two codes answered, or one answered after the account changed,
          // the later is refused.
          correctNumber: account.lastEventNumber + 1,
          payload: {
            twoFactor: { method: "email", enabled: true },
            ...(context.session?.root && {
              credentialVersionSession: context.session.root,
            }),
          },
        },
      ],
    },
  });

  return {
    response: { receipt: { challenge } },
    statusCode,
    tokens: _tokens,
  };
};
