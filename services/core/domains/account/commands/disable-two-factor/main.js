import deps from "./deps.js";

// Passwords that can be tried for one account within the window, as
// `account.register` counts registrations. No more than the request times
// the store keeps, see the event store's handlers.
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW = 15 * 60 * 1000;

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, since a command's build holds
// only its own files. Shaped as a version 4 UUID, which is what a root is
// checked to be.
const rootFor = (parts) => {
  const hash = deps.createHash("sha256").update(JSON.stringify(parts)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

// Counts this try before any password is compared, and refuses it if the
// account's limit is reached. The count is an aggregate of its own in the
// account store, on a root worked out from the account's, and is numbered. A
// count that loses its number to another at the same moment is read and
// checked again, until it is written or the limit is reached. Each lost
// number is one more counted, so the limit ends the tries. A refused try
// counts nowhere.
const countAttempt = async ({ account, aggregateFn, logEventsFn, generateRootFn }) => {
  const root = rootFor(["account.disable-two-factor", account.root]);

  for (;;) {
    const count = await aggregateFn(root, { notFoundThrows: false });
    const recent = (count?.state.requests || []).filter(
      (requested) => Date.now() - new Date(requested).getTime() < ATTEMPT_WINDOW
    );
    if (recent.length >= MAX_ATTEMPTS)
      throw deps.invalidArgumentError.message(
        "Too many passwords have been tried. Try again in a few minutes.",
        { info: { reason: "requests" } }
      );

    try {
      await logEventsFn([
        {
          root,
          action: "request",
          correctNumber: count ? count.lastEventNumber + 1 : 0,
          // The id keeps a repeated idempotency key from making two tries
          // look like one event, which the store would drop without counting.
          payload: {
            requested: new Date().toISOString(),
            requestId: generateRootFn(),
          },
        },
      ]);
      return;
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
  }
};

// Turns off the second proof of the account in the caller's token. The
// session is one proof. The other is by what is being turned off. For a
// mailed code it is the account's password: a mail is not asked for, so that
// someone who lost the mailbox and is still signed in can turn it off. For
// an authenticator app it is a code from the app or a recovery code, so
// that the password alone does not turn it off.
export default async ({
  payload,
  context,
  aggregateFn,
  commandFn,
  logEventsFn,
  generateRootFn,
}) => {
  const account = await aggregateFn(context.account.root);

  // It is off already: there is nothing to do, and nothing is compared.
  if (!account.state.twoFactor?.enabled) return;

  if (account.state.twoFactor.method == "app") {
    // No code is a wrong one.
    if (typeof payload.code != "string")
      throw deps.invalidArgumentError.message("This code is wrong.", {
        info: { reason: "wrong" },
      });

    // The command that owns the codes counts the try and says whether the
    // code is right. A wrong one is refused there. What it would have the
    // account keep is not written: the event below is numbered from the
    // same account, so the code turns it off once, and an account whose
    // second proof is off asks for no code and has no use for the recovery
    // codes it keeps.
    await commandFn({
      domain: "account",
      name: "verify-authenticator",
      payload: { code: payload.code },
      options: { account: context.account.root, counted: true },
    });
  } else {
    await countAttempt({ account, aggregateFn, logEventsFn, generateRootFn });

    // bcrypt reads only the first 72 bytes, so a longer password that starts
    // with the right one would compare as right: it is compared all the same,
    // for the time that takes, and is wrong. No password is a wrong one.
    const { password } = payload;
    if (
      typeof password != "string" ||
      !(await deps.compare(password, account.state.password)) ||
      Buffer.byteLength(password) > 72
    )
      throw deps.badRequestError.message("This password is wrong.", {
        info: { reason: "password" },
      });
  }

  return {
    events: [
      {
        action: "disable-two-factor",
        root: context.account.root,
        // Numbered, so of two requests at once one is refused, and neither
        // is written over an account that changed since it was read.
        correctNumber: account.lastEventNumber + 1,
        payload: {
          twoFactor: { enabled: false },
          ...(context.session?.root && {
            credentialVersionSession: context.session.root,
          }),
        },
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
