import deps from "./deps.js";

// Passwords that can be tried for one account within the window, as
// `account.disable-two-factor` counts passwords. No more than the request
// times the store keeps, see the event store's handlers.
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

// Counts this try before the current password is compared, and refuses it if
// the account's limit is reached.
const countAttempt = async ({ account, aggregateFn, logEventsFn, generateRootFn }) => {
  const root = rootFor(["account.set-password", account.root]);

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

// Replaces the password of the username account in the caller's token. The
// caller must prove the current password so a stolen session alone cannot
// lock out the owner; a forgotten password goes through `account.recover-password`.
export default async ({
  payload,
  context,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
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
  const { currentPassword, password } = payload;
  if ([...password].length < 10 || Buffer.byteLength(password) > 72)
    throw deps.badRequestError.message(
      "A password must be at least 10 characters and at most 72 bytes long.",
      { info: { reason: "password_length" } }
    );

  await countAttempt({ account, aggregateFn, logEventsFn, generateRootFn });

  // bcrypt reads only the first 72 bytes, so a longer password that starts
  // with the right one would compare as right: it is compared all the same,
  // for the time that takes, and is wrong.
  if (
    typeof currentPassword != "string" ||
    !(await deps.compare(currentPassword, account.state.password)) ||
    Buffer.byteLength(currentPassword) > 72
  )
    throw deps.badRequestError.message("This password is wrong.", {
      info: { reason: "password" },
    });

  return {
    events: [
      {
        action: "set-password",
        root: context.account.root,
        // Numbered, so of two replacements at once one is refused, and
        // neither is written over an account that changed since it was read.
        correctNumber: account.lastEventNumber + 1,
        // The hash only, plus the acting session so sibling sessions are revoked.
        payload: {
          password: await deps.hash(password),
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
