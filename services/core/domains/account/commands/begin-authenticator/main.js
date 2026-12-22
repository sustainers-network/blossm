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

// Counts this try before the password is compared, and refuses it if the
// account's limit is reached.
const countAttempt = async ({ account, aggregateFn, logEventsFn, generateRootFn }) => {
  const root = rootFor(["account.begin-authenticator", account.root]);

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

// A secret as authenticator apps read it: base32 with no padding (RFC 4648).
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const base32 = (bytes) =>
  [...bytes]
    .map((byte) => byte.toString(2).padStart(8, "0"))
    .join("")
    .match(/.{1,5}/g)
    .map((bits) => ALPHABET[parseInt(bits.padEnd(5, "0"), 2)])
    .join("");

// Starts setting up an authenticator app as the second proof of the account
// in the caller's token. When the account has a password, the caller must
// prove it beside the session so a stolen session alone cannot lock the owner
// out by enrolling an app. A new secret is made and answered, once, for the
// app to keep. Nothing asks for its codes yet: the account keeps it
// encrypted, as waiting, until `account.confirm-authenticator` is sent a
// code made from it. Asking again makes another secret, and the one before
// stops waiting.
export default async ({
  payload = {},
  context,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  const account = await aggregateFn(context.account.root);

  // A username account whose setup has not finished is not changed: its
  // next event is not this command's to write.
  if (account.state.username && account.state.outcome != "registered")
    throw deps.conflictError.message("This account is still being set up.", {
      info: { reason: "registering" },
    });

  // A second proof is turned off before another is turned on.
  if (account.state.twoFactor?.enabled)
    throw deps.conflictError.message(
      "This account already asks for a second proof.",
      { info: { reason: "two-factor-enabled" } }
    );

  // An account with a password requires proving it before enrolling an app.
  // An email-only account has no password and continues directly.
  if (typeof account.state.password == "string") {
    await countAttempt({ account, aggregateFn, logEventsFn, generateRootFn });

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

  // 160 random bits, the length the apps expect of a SHA-1 secret.
  const secret = deps.randomBytes(20);

  const network = context.network || process.env.NETWORK;
  // What the app shows beside its codes: the network and the username,
  // which is public. An account with no username is shown as the network
  // alone. Never an email.
  const label = [network, account.state.username]
    .filter(Boolean)
    .map(encodeURIComponent)
    .join(":");
  const text = base32(secret);

  return {
    events: [
      {
        action: "begin-authenticator",
        root: context.account.root,
        // Numbered, so of two requests at once one is refused, and neither
        // is written over an account that changed since it was read.
        correctNumber: account.lastEventNumber + 1,
        payload: {
          // What this setting up of an app is known by, new each time: a
          // code is proof for the app it was checked against and no other.
          authenticatorId: deps.randomBytes(16).toString("hex"),
          // The secret is kept encrypted with a key of its own, and is in
          // no event, step, notice, log or error as it is.
          authenticatorPending: await deps.encrypt({
            message: secret.toString("hex"),
            key: "secret",
            ring: "authenticator",
            location: "global",
            project: process.env.GCP_PROJECT,
            format: "base64",
          }),
        },
      },
    ],
    response: {
      secret: text,
      uri: `otpauth://totp/${label}?secret=${text}&issuer=${encodeURIComponent(
        network
      )}&algorithm=SHA1&digits=6&period=30`,
    },
  };
};
