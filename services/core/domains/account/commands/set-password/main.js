import deps from "./deps.js";

// Replaces the password of the username account in the caller's token. The
// session is the proof: the password it replaces is not asked for, so that a
// person who got back in another way can choose a new one.
export default async ({ payload, context, aggregateFn }) => {
  const account = await aggregateFn(context.account.root);

  // Only a username is signed in to with a password. An account with none
  // would keep one that nothing ever compares.
  if (!account.state.username)
    throw deps.badRequestError.message("This account has no username.", {
      info: { reason: "no-username" },
    });

  // An account whose setup has not finished is not changed: its next event
  // is not this command's to write.
  if (account.state.outcome != "registered")
    throw deps.conflictError.message("This account is still being set up.", {
      info: { reason: "registering" },
    });

  // The rule `account.register` has: a copy, since a command's build holds
  // only its own files. bcrypt reads only the first 72 bytes, so a longer
  // password would be silently cut short.
  const { password } = payload;
  if ([...password].length < 10 || Buffer.byteLength(password) > 72)
    throw deps.badRequestError.message(
      "A password must be at least 10 characters and at most 72 bytes long.",
      { info: { reason: "password_length" } }
    );

  return {
    events: [
      {
        action: "set-password",
        root: context.account.root,
        // Numbered, so of two replacements at once one is refused, and
        // neither is written over an account that changed since it was read.
        correctNumber: account.lastEventNumber + 1,
        // The hash only.
        payload: { password: await deps.hash(password) },
      },
    ],
    response: {
      receipt: {
        account: {
          root: context.account.root,
          service: process.env.SERVICE,
          network: process.env.NETWORK,
        },
      },
    },
  };
};
