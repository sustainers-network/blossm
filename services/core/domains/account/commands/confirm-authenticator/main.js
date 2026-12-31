import deps from "./deps.js";

// Turns on an authenticator app as the second proof of the account in the
// caller's token, once a code made from the secret that is waiting is sent:
// so it is on only for someone whose app holds that secret now. From then
// on a sign-in with a password or a mailed code also needs a code from the
// app, or one of the recovery codes answered here, the only time they are
// plain.
export default async ({ payload, context, aggregateFn, commandFn }) => {
  const account = await aggregateFn(context.account.root);

  // A second proof is turned off before another is turned on.
  if (account.state.twoFactor?.enabled)
    throw deps.conflictError.message(
      "This account already asks for a second proof.",
      { info: { reason: "two-factor-enabled" } }
    );

  // `account.begin-authenticator` makes the secret a code is made from.
  if (!account.state.authenticatorPending)
    throw deps.conflictError.message(
      "No authenticator app is being set up for this account.",
      { info: { reason: "no-authenticator" } }
    );

  // The command that owns the codes says whether this one is right, and
  // what the account is then to keep. A wrong one is refused there.
  const {
    body: { number, proof, recoveryCodes },
  } = await commandFn({
    domain: "account",
    name: "verify-authenticator",
    payload: { code: payload.code },
    options: { account: context.account.root, purpose: "confirm", counted: true },
  });

  return {
    events: [
      {
        ...proof,
        payload: {
          ...proof.payload,
          ...(context.session?.root && {
            credentialVersionSession: context.session.root,
          }),
        },
        root: context.account.root,
        // Numbered from the account as the code was checked against it, so
        // of two confirmations at once one is refused, and so is one for a
        // secret that stopped waiting meanwhile.
        correctNumber: number,
      },
    ],
    response: {
      recoveryCodes,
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
