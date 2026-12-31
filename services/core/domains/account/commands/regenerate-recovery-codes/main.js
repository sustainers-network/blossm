import deps from "./deps.js";

// Replaces every recovery code of the account in the caller's token with
// new ones, answered here, the only time they are plain. The session is one
// proof and a code from the authenticator app the other: a recovery code
// does not make new ones.
export default async ({ payload, context, aggregateFn, commandFn }) => {
  const account = await aggregateFn(context.account.root);

  const { twoFactor } = account.state;
  if (!twoFactor?.enabled || twoFactor.method != "app")
    throw deps.conflictError.message(
      "This account has no authenticator app.",
      { info: { reason: "no-authenticator" } }
    );

  // The command that owns the codes counts the try, says whether the code
  // is right, and makes the new ones. A wrong one is refused there.
  const {
    body: { number, proof, recoveryCodes },
  } = await commandFn({
    domain: "account",
    name: "verify-authenticator",
    payload: { code: payload.code },
    options: {
      account: context.account.root,
      purpose: "regenerate",
      counted: true,
    },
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
        // of two requests at once one is refused, and the codes it was
        // answered are then no codes of the account.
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
