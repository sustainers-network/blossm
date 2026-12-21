import deps from "./deps.js";

// A code from an authenticator app, as the apps make it (RFC 6238): six
// digits from an HMAC-SHA-1 of the number of 30 second steps since 1970. A
// code of the step before or after is taken too, for a clock that is off.
const STEP_SECONDS = 30;
const DIGITS = 6;
const SKEW_STEPS = 1;

// Recovery codes an account is given at a time, each 128 random bits
// written as 32 hex digits.
const RECOVERY_CODES = 10;
const RECOVERY_CODE = /^[0-9a-f]{32}$/;

// Codes that can be tried for one account within the window by the commands
// that ask for a count, as `account.disable-two-factor` counts passwords. No
// more than the request times the store keeps, see the event store's
// handlers.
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

// Counts this try before any code is compared, and refuses it if the
// account's limit is reached. The count is an aggregate of its own in the
// account store, on a root worked out from the account's, and is numbered. A
// count that loses its number to another at the same moment is read and
// checked again, until it is written or the limit is reached. Each lost
// number is one more counted, so the limit ends the tries. A refused try
// counts nowhere.
const countAttempt = async ({
  root,
  purpose,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  const count = rootFor([
    purpose == "confirm"
      ? "account.confirm-authenticator-attempts"
      : "account.authenticator-attempts",
    root,
  ]);

  for (;;) {
    const counted = await aggregateFn(count, { notFoundThrows: false });
    const recent = (counted?.state.requests || []).filter(
      (requested) => Date.now() - new Date(requested).getTime() < ATTEMPT_WINDOW
    );
    if (recent.length >= MAX_ATTEMPTS)
      throw deps.invalidArgumentError.message(
        "Too many codes have been tried. Try again in a few minutes.",
        { info: { reason: "requests" } }
      );

    try {
      await logEventsFn([
        {
          root: count,
          action: "request",
          correctNumber: counted ? counted.lastEventNumber + 1 : 0,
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

// The code an app shows for a secret during one step.
const totp = (secret, step) => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = deps.createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1] & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** DIGITS).padStart(
    DIGITS,
    "0"
  );
};

// Whether two texts are the same, in a time that says nothing of where they
// differ.
const same = (a, b) =>
  a.length == b.length && deps.timingSafeEqual(Buffer.from(a), Buffer.from(b));

// What is kept of a recovery code: a salt of its own and the SHA-256 digest
// of the two. The codes are random and long, so a fast hash keeps them.
const digest = (code, salt = deps.randomBytes(16).toString("hex")) =>
  `${salt}:${deps
    .createHash("sha256")
    .update(`${salt}:${code}`)
    .digest("hex")}`;

// One answer for every code that proves nothing, whatever kind it is and
// whatever the account has.
const wrong = () =>
  deps.invalidArgumentError.message("This code is wrong.", {
    info: { reason: "wrong" },
  });

// Says whether a code proves that its sender holds an account's
// authenticator app, or one of its recovery codes, and what the account is
// then to keep: the event to write, and the number to write it at. It writes
// no such event itself. The command that asks writes it, or has it written,
// so that a code is accepted once: the event is numbered from the account as
// it was read here, and of two uses of one code the later is refused.
//
// `options.account` is the root of the account. `options.purpose` is what
// the code is for when it is not a sign-in or turning the second proof off:
// `confirm`, a first code for a secret that is waiting, which makes that
// secret the account's and makes its recovery codes, or `regenerate`, which
// makes new recovery codes. Neither takes a recovery code, and each answers
// the new codes, the only time they are plain. `options.counted` has the try
// counted against the account first.
//
// Called by `challenge.answer`, `account.confirm-authenticator`,
// `account.regenerate-recovery-codes` and `account.disable-two-factor` only,
// and on no gateway.
export default async ({
  payload,
  options: { account: root, purpose, counted } = {},
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (!root) throw deps.badRequestError.message("No account is named.");

  const account = await aggregateFn(root, { notFoundThrows: false });
  const state = account?.state || {};

  // The secret a code is made from, encrypted: the one waiting for its
  // first code, or the one the account asks codes of while its second proof
  // is the app.
  const sealed =
    purpose == "confirm"
      ? state.authenticatorPending
      : state.twoFactor?.enabled &&
        state.twoFactor.method == "app" &&
        state.authenticatorSecret;
  if (!sealed) throw wrong();

  if (counted)
    await countAttempt({
      root,
      purpose,
      aggregateFn,
      logEventsFn,
      generateRootFn,
    });

  // As a person may type it: with spaces or dashes, in either case.
  const code = `${payload.code}`.replace(/[\s-]/g, "").toLowerCase();

  const number = account.lastEventNumber + 1;
  // Which setting up of an app the code is checked against, named in the
  // event of its use: `challenge.answer` writes that use only to an account
  // that still has that app.
  const { authenticatorId } = state;

  // A recovery code is used once: the event names what the account keeps of
  // it, and the account's store then keeps it no longer.
  if (!purpose && RECOVERY_CODE.test(code)) {
    const used = state.recoveryCodes.find((stored) =>
      same(stored, digest(code, stored.split(":")[0]))
    );
    if (!used) throw wrong();
    return {
      response: {
        number,
        proof: {
          action: "use-recovery-code",
          payload: { recoveryCode: used, authenticatorId },
        },
      },
    };
  }

  if (!new RegExp(`^\\d{${DIGITS}}$`).test(code)) throw wrong();

  // The secret is read here, for the one use of making the codes to compare
  // with, and is kept nowhere.
  const secret = Buffer.from(
    await deps.decrypt({
      message: sealed,
      key: "secret",
      ring: "authenticator",
      location: "global",
      project: process.env.GCP_PROJECT,
    }),
    "hex"
  );

  // The step the code is of. One the account has accepted a code of, or an
  // earlier one, is never accepted again.
  const now = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  const step = Array.from(
    { length: 2 * SKEW_STEPS + 1 },
    (_, index) => now - SKEW_STEPS + index
  ).find(
    (candidate) =>
      candidate > (state.totpStep ?? -1) && same(totp(secret, candidate), code)
  );
  if (step == undefined) throw wrong();

  const recoveryCodes =
    purpose &&
    Array.from({ length: RECOVERY_CODES }, () =>
      deps.randomBytes(16).toString("hex")
    );
  const fresh = recoveryCodes && {
    recoveryCodes: recoveryCodes.map((made) => digest(made)),
  };

  return {
    response: {
      number,
      proof:
        purpose == "confirm"
          ? {
              action: "enable-authenticator",
              payload: {
                twoFactor: { method: "app", enabled: true },
                authenticatorSecret: sealed,
                totpStep: step,
                ...fresh,
              },
            }
          : purpose == "regenerate"
          ? {
              action: "regenerate-recovery-codes",
              payload: { totpStep: step, ...fresh },
            }
          : {
              action: "record-totp-step",
              payload: { totpStep: step, authenticatorId },
            },
      ...(recoveryCodes && { recoveryCodes }),
    },
  };
};
