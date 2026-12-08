import deps from "./deps.js";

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
// in the caller's token. A new secret is made and answered, once, for the
// app to keep. Nothing asks for its codes yet: the account keeps it
// encrypted, as waiting, until `account.confirm-authenticator` is sent a
// code made from it. Asking again makes another secret, and the one before
// stops waiting.
export default async ({ context, aggregateFn }) => {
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
