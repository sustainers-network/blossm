import { isIP, isIPv6 } from "node:net";

import deps from "./deps.js";

const rule = "authenticate.challenge.core";

// Passwords one caller can try for one username within the window. No more
// than the request times the store keeps, see the event store's handlers.
const MAX_ATTEMPTS = 5;
const ATTEMPT_WINDOW = 15 * 60 * 1000;

// How many times a password that was found right is asked for again, right
// or wrong, as `challenge.answer` allows for a code.
const maxPickups = 5;

// What a password is compared with when the username has no account, so that
// an unknown username is refused after the same work as a wrong password. It
// is made as an account's hash is, from random bytes nobody kept.
const dummy = "$2b$10$XJpqf5U5734AGilezt6IjOhvKCJz5/.BDhLl9bQup9Lh7yur9eZXC";

const digest = (parts) =>
  deps.createHash("sha256").update(JSON.stringify(parts)).digest();

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, since a command's build holds
// only its own files. Shaped as a version 4 UUID, which is what a root is
// checked to be.
const rootFor = (parts) => {
  const hash = digest(parts);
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

// The part of an address that says who is calling, as `challenge.issue` works
// it out: a copy, for the same reason. A host on IPv6 is usually handed a
// whole /64, so its first four groups are what stay the same. Anything that
// isn't one address is no caller at all.
const caller = (ip) => {
  if (!isIP(ip)) return undefined;
  if (!isIPv6(ip)) return ip;
  // Write out the groups that "::" stands for, then keep the first four.
  const [head, tail] = ip.split("::");
  const before = head ? head.split(":") : [];
  const after = tail ? tail.split(":") : [];
  return (
    tail === undefined
      ? before
      : [...before, ...Array(8 - before.length - after.length).fill("0"), ...after]
  )
    .slice(0, 4)
    .join(":");
};

// Counts this try before any password is compared, and refuses it if the
// caller's limit is reached. Tries with no usable address share one count.
//
// The limit is on the caller together with the username, known or not. The
// username alone has none: nothing tells its owner from anyone else before
// the password is compared, so a limit there would let anyone lock the owner
// out. Everyone's tries at a username are counted together all the same, for
// whoever watches, and refuse nobody.
//
// Each count is an aggregate of its own in the challenge store, on a root
// worked out from the account's root. The caller's is numbered, and a count
// that loses its number to another at the same moment is read and checked
// again, until it is written or the limit is reached. Each lost number is
// one more counted, so the limit ends the tries. A refused try counts
// nowhere.
const countAttempt = async ({
  identity,
  ip,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  const root = rootFor(["password-attempts", identity, caller(ip) ?? ""]);
  // The id keeps a repeated idempotency key from making two tries look like
  // one event, which the store would drop without counting. A time and an id
  // are all a count holds.
  const tried = () => ({
    requested: new Date().toISOString(),
    requestId: generateRootFn(),
  });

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
          payload: tried(),
        },
        // Everyone's tries together. Not numbered: it refuses nobody, so it
        // has no slot to compete for, and is written with the caller's count
        // or not at all.
        {
          root: rootFor(["password-attempts", identity]),
          action: "request",
          payload: tried(),
        },
      ]);
      return;
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
  }
};

// One answer for a username nobody has, a wrong password, and a right
// password for another account than the one this session proved.
const credentials = () =>
  deps.badRequestError.message("This username or password is wrong.", {
    info: { reason: "credentials" },
  });

// How a sign-in ends when `session.upgrade` refuses the session for good,
// by the reason it gives, and what the person is then answered.
const refused = {
  "session-has-account": () =>
    deps.conflictError.message("This session already has an account.", {
      info: { reason: "session-has-account" },
    }),
  "session-terminated": () =>
    deps.badRequestError.message("This session is terminated.", {
      info: { reason: "session-terminated" },
    }),
};

// Run because a session's `authenticate` event was saved: by the request that
// saved it, before it answers, and by that event's notice until the work is
// stored as done. `operation.source` is the stored event and `operation.id`
// its hash. Everything written is taken from that event, so a second run
// writes the same. No token is signed here: a notice has nobody to hand one
// to.
const complete = async ({ operation: { id, source }, context, commandFn }) => {
  const { upgrade } = source.payload;

  const done = (outcome, given) => ({
    events: [
      {
        action: "complete",
        root: source.headers.root,
        // Not numbered: a pickup can be written to this root while this work
        // runs. The step keeps it once all the same.
        // References only.
        payload: { source: id, outcome, ...given },
      },
    ],
  });

  // Writes the account and its principal to the session. It signs nothing.
  try {
    await commandFn({
      domain: "session",
      name: "upgrade",
      payload: upgrade,
      step: "session-upgrade",
    });
  } catch (error) {
    // A refusal that will not change is recorded as how this sign-in ended,
    // so that it is not tried forever.
    const reason = error.publicInfo?.reason;
    if (!Object.hasOwn(refused, reason)) throw error;
    return done(reason);
  }

  return done("completed", { session: context.session, ...upgrade });
};

export default async ({
  operation,
  payload,
  context,
  claims,
  // The caller's address, when the request came through a gateway.
  ip,
  aggregateFn,
  commandFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (operation) return complete({ operation, context, commandFn });

  // normalize.js has lowercased the username.
  const { username, password } = payload;

  // The root a username's account has, if it has one, as `account.register`
  // works it out. A session proves one password: its proof is a root of its
  // own, worked out from the session.
  const accountRoot = rootFor(["account.identity", "username", username]);
  const root = rootFor(["password-auth", context.session.root]);

  await countAttempt({
    identity: accountRoot,
    ip,
    aggregateFn,
    logEventsFn,
    generateRootFn,
  });

  const [account, proof] = await Promise.all([
    aggregateFn(accountRoot, { domain: "account", notFoundThrows: false }),
    aggregateFn(root, { notFoundThrows: false }),
  ]);

  // One comparison for every request that gets this far, whether or not the
  // username has an account. bcrypt reads only the first 72 bytes, so a
  // longer password that starts with the right one would compare as right:
  // it is compared all the same, for the time that takes, and is wrong.
  const right = async () =>
    (await deps.compare(password, account?.state.password || dummy)) &&
    Buffer.byteLength(password) <= 72;

  // What a password found right is answered with, the first time and every
  // time it is asked again. `thenFn` runs once the work above is stored as
  // done, whoever did it, and `completion` is that stored `complete` event.
  // `stored` is the proof the session already had: what it proved is another
  // account's when this request names another username.
  const accepted = (stored) => {
    if (stored && stored.state.upgrade.account.root != accountRoot)
      throw credentials();
    return {
      afterCommit: { rule, event: { root, number: 0 } },
      statusCode: 202,
      thenFn: async ({ completion }) => {
        const { outcome, account, principal } = completion.payload;
        if (outcome != "completed") throw refused[outcome]();

        // Sign a token for the session as it is now stored. Nothing is
        // written, so asking again signs another for the same session and
        // expiry.
        const {
          body: { _tokens, context: newContext },
        } = await commandFn({
          domain: "session",
          name: "access",
          context: { ...context, account, principal },
        });

        return {
          response: { receipt: { account }, context: newContext },
          tokens: _tokens,
        };
      },
    };
  };

  // A password this session already proved is picked up where it is: by a
  // caller that never got its answer, or whose request failed partway.
  if (proof) {
    // It is asked for again a few times at most, right password or wrong.
    if ((proof.state.pickupAttempts || 0) >= maxPickups)
      throw deps.invalidArgumentError.message(
        "This sign-in could not be recovered. Start a new session.",
        { info: { reason: "pickup-attempts" } }
      );

    // Count this try before the password is compared. The event is numbered,
    // so tries at the same moment compete for one slot, and one that doesn't
    // get it fails on the event number without a comparison.
    await logEventsFn([
      {
        root,
        action: "pickup",
        correctNumber: proof.lastEventNumber + 1,
        payload: {
          // Distinct tries must reach the event-number check even when the
          // caller reuses an idempotency key.
          attemptId: generateRootFn(),
        },
      },
    ]);

    if (!(await right())) throw credentials();
    return accepted(proof);
  }

  if (!(await right())) throw credentials();

  // An account whose setup stopped partway is finished before it is signed
  // in to, by the command that owns that work. Its principal is the
  // account's admin only once it is.
  if (account.state.outcome != "registered")
    await commandFn({
      domain: "account",
      name: "register",
      payload,
      options: { finish: true },
    });

  try {
    // The proof, written before anything else. It names what the session is
    // to be given, and never the username or the password. Written here and
    // not handed back to be written, so that a refused number can be
    // answered below.
    await logEventsFn([
      {
        root,
        action: "authenticate",
        correctNumber: 0,
        payload: {
          authenticated: new Date().toISOString(),
          authenticationNumber: 0,
          method: "password",
          upgrade: {
            account: account.state.account,
            principal: account.state.principal,
          },
          ...(claims && { claims }),
        },
      },
    ]);
  } catch (error) {
    if (error.statusCode != 412) throw error;
    // Another request of this session wrote its proof between the read above
    // and this write. This request's password was compared and found right,
    // so it carries on from that proof if it is of the same account, and
    // uses none of the pickups.
    const winner = await aggregateFn(root, { notFoundThrows: false });
    if (!winner) throw error;
    return accepted(winner);
  }

  return accepted();
};
