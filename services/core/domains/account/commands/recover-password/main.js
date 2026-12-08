import deps from "./deps.js";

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

// Asks for a username's password to be replaced, proved by a code mailed to
// the email its account has. Every username is answered the same: one with
// an account and an email, one with an account and none, and one nobody has.
// Nothing is replaced here: the events that do it are written by
// `challenge.answer` once the code is answered.
export default async ({ payload, context, commandFn, aggregateFn }) => {
  // normalize.js has lowercased the username.
  const { username, newPassword } = payload;

  // The rule `account.register` has: a copy, since a command's build holds
  // only its own files. bcrypt reads only the first 72 bytes, so a longer
  // password would be silently cut short. Asked of every request, before
  // anything is read, so it says nothing about the username.
  if ([...newPassword].length < 10 || Buffer.byteLength(newPassword) > 72)
    throw deps.badRequestError.message(
      "A password must be at least 10 characters and at most 72 bytes long.",
      { info: { reason: "password_length" } }
    );

  // The root a username's account has, if it has one.
  const accountRoot = rootFor(["account.identity", "username", username]);
  const account = await aggregateFn(accountRoot, { notFoundThrows: false });

  // The hash is made for every request, whether or not there is an account
  // to keep it. The hash only is ever stored.
  const password = await deps.hash(newPassword);

  // Only an account that was given an email can be recovered. An address is
  // added to an account whose setup has finished and to no other.
  const recoverable = Boolean(account?.state.emailClaim);

  const {
    body: {
      _tokens,
      receipt: { challenge },
    },
    statusCode,
  } = await commandFn({
    name: "issue",
    domain: "challenge",
    // With no email the challenge is mailed to nobody, and is otherwise made,
    // stored and answered as any other.
    payload: recoverable
      ? {
          email: await deps.decrypt({
            message: account.state.emailEncrypted,
            key: "address",
            ring: "email",
            location: "global",
            project: process.env.GCP_PROJECT,
          }),
        }
      : {},
    options: {
      // What the request is counted against: the root worked out from the
      // username, which is there whether or not an account is. So each
      // username is refused after as many requests, whatever it has.
      identity: accountRoot,
      // What the mail says the code is for, when there is a mail.
      purpose: "recover-password",
      ...(recoverable && {
        // An account whose second proof is an authenticator app asks for
        // it here too: the mailed code then replaces nothing, and a code
        // from the app or a recovery code is asked for next. A second proof
        // that is a mailed code is not asked for: the mailbox is the proof
        // either way.
        ...(account.state.twoFactor?.enabled &&
          account.state.twoFactor.method == "app" && {
            required: { method: "app" },
            account: account.state.account,
          }),
        events: [
          {
            domain: "account",
            service: process.env.SERVICE,
            action: "set-password",
            root: accountRoot,
            // Numbered, so it is written only to the account as it is now:
            // of two recoveries answered, or one and a password replaced
            // meanwhile, the later is refused.
            correctNumber: account.lastEventNumber + 1,
            payload: { password },
          },
        ],
        // The answer signs the session in to the account, when the session
        // has no principal. One that has a principal may hold roles on it,
        // which only `session.save` hands over: it signs in there, with the
        // new password.
        ...(!context.principal && {
          upgrade: {
            account: account.state.account,
            principal: account.state.principal,
          },
        }),
      }),
    },
  });

  return {
    response: {
      message: "If this account has a recovery email, a code was sent.",
      receipt: { challenge },
    },
    statusCode,
    tokens: _tokens,
  };
};
