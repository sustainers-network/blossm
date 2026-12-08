import { isIP, isIPv6 } from "node:net";

import deps from "./deps.js";

const rule = "authenticate.challenge.core";

// Wrong passwords one caller can try for one username within the window: a
// try is counted before its password is compared, and taken back when the
// password is found right. No more than the request times the store keeps,
// see the event store's handlers.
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
//
// Answers where the caller's try was counted, so that it can be taken back
// if its password is found right.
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
    const mine = tried();
    const count = await aggregateFn(root, { notFoundThrows: false });
    const recent = (count?.state.requests || []).filter(
      (requested) => Date.now() - new Date(requested).getTime() < ATTEMPT_WINDOW
    );
    if (recent.length >= MAX_ATTEMPTS)
      throw deps.invalidArgumentError.message(
        "Too many passwords have been tried. Try again in a few minutes.",
        { info: { reason: "requests" } }
      );

    const number = count ? count.lastEventNumber + 1 : 0;
    try {
      await logEventsFn([
        {
          root,
          action: "request",
          correctNumber: number,
          payload: mine,
        },
        // Everyone's tries together. Not numbered: it refuses nobody, so it
        // has no slot to compete for, and is written with the caller's count
        // or not at all. Nothing is taken back from it: it says how many
        // passwords a username was sent, right ones among them.
        {
          root: rootFor(["password-attempts", identity]),
          action: "request",
          payload: tried(),
        },
      ]);
      return { root, number, requestId: mine.requestId };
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

// A step with a numbered event is refused whole when that number is taken.
const numbered = (events) =>
  events.some((event) => event.correctNumber != undefined);

// How a sign-in ends when it cannot go on as it was proved, and what the
// person is then answered: a merge that went stale, by this command's own
// name for it, and a session that `session.upgrade` refuses for good, by the
// reason it gives.
const refused = {
  "stale-merge": () =>
    deps.invalidArgumentError.message(
      "This sign-in is out of date. Send the password again.",
      { info: { reason: "stale-merge" } }
    ),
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
const complete = async ({
  operation: { id, source },
  context,
  commandFn,
  logEventsFn,
}) => {
  const { events = [], upgrade, required } = source.payload;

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

  // The account asks for a second proof before anyone is signed in to it.
  // Nothing the proof carried is written and the session is given nothing:
  // all of it goes to the second challenge, which the request makes once
  // this is stored, and is written when that one is answered.
  if (required) return done("next-factor");

  // The events the proof carried, one step for each store they go to, as
  // `challenge.answer` writes a challenge's: a copy, since a command's build
  // holds only its own files. A store with a numbered event goes first: that
  // is the session principal giving up its roles to the account's, numbered
  // from when the merge was worked out. The rest follow in the order of
  // their names.
  const stores = Object.entries(
    Object.groupBy(events, ({ service, domain }) => `${service}.${domain}`)
  ).sort(
    ([a, x], [b, y]) => numbered(y) - numbered(x) || (a < b ? -1 : 1)
  );

  for (const [index, [store, carried]] of stores.entries()) {
    try {
      await logEventsFn(carried, { step: `carried:${store}` });
    } catch (error) {
      // The session's principal changed after the merge was worked out, so the
      // merge is out of date and will stay so. Nothing else has been written.
      // Recorded as how this proof ended, so that it is not tried forever.
      if (index || !numbered(carried) || error.statusCode != 412) throw error;
      return done("stale-merge");
    }
  }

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
    // so that it is not tried forever. What the proof carried is written by
    // now.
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
  // `events` are any events to write once the password is found right and
  // before the session is given the account: `session.save` works them out,
  // to hand the roles of the session's own principal to the account's.
  options: { events } = {},
  aggregateFn,
  commandFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (operation) return complete({ operation, context, commandFn, logEventsFn });

  // normalize.js has lowercased the username.
  const { username, password } = payload;

  // The root a username's account has, if it has one, as `account.register`
  // works it out. A session proves one password: its proof is a root of its
  // own, worked out from the session.
  const accountRoot = rootFor(["account.identity", "username", username]);
  const root = rootFor(["password-auth", context.session.root]);

  const counted = await countAttempt({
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
  //
  // A password found right takes its try back from the caller's count, so
  // that only wrong passwords use the limit up: whoever knows the password
  // signs in as often as they like. Taken back before anything else is
  // written, by the id of this request's own try, so no other try is taken
  // back with it, and numbered just after that try. It is tried once. If the
  // number is taken, by another try from the same address at the same
  // moment, or the store does not answer, the try stays counted and the
  // sign-in goes on all the same.
  const right = async () => {
    if (
      !(await deps.compare(password, account?.state.password || dummy)) ||
      Buffer.byteLength(password) > 72
    )
      return false;
    try {
      await logEventsFn([
        {
          root: counted.root,
          action: "release-request",
          correctNumber: counted.number + 1,
          payload: { requestId: counted.requestId },
        },
      ]);
    } catch {
      // The try stays counted.
    }
    return true;
  };

  // The challenge for the second proof, when the account asks for one: made
  // by the command that owns it, on a root worked out from this session's
  // proof, or picked up when it is there. Answered with where it is, how it
  // is answered and a token for answering it, and with no access token.
  const owed = async () => {
    const {
      body: { _tokens, receipt, required },
    } = await commandFn({
      domain: "challenge",
      name: "issue-factor",
      options: { proof: root },
    });
    return { response: { receipt, required }, tokens: _tokens };
  };
  // That answer, when a request that picks a proof up has asked for it
  // already.
  let pickedUp;

  // What a password found right is answered with, the first time and every
  // time it is asked again. `thenFn` runs once the work above is stored as
  // done, whoever did it, and `completion` is that stored `complete` event.
  // `stored` is the proof the session already had: what it proved is another
  // account's when this request names another username. `number` is the
  // number of the proof's event.
  const accepted = (stored, number = stored.state.authenticationNumber) => {
    if (stored && stored.state.upgrade.account.root != accountRoot)
      throw credentials();
    return {
      afterCommit: { rule, event: { root, number } },
      statusCode: 202,
      thenFn: async ({ completion }) => {
        const { outcome, account, principal } = completion.payload;
        if (outcome == "next-factor") return pickedUp ?? owed();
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

  // The proof. It names what the session is to be given and the events to
  // write first, and never the username or the password.
  const prove = (number) => ({
    root,
    action: "authenticate",
    correctNumber: number,
    payload: {
      authenticated: new Date().toISOString(),
      authenticationNumber: number,
      method: "password",
      upgrade: {
        account: account.state.account,
        principal: account.state.principal,
      },
      // The second proof an account asks for after its password: a code
      // from its authenticator app, or a code mailed to its address. Read
      // with the password, so an account that asks for one is never signed
      // in to without it.
      ...(account.state.twoFactor?.enabled &&
        (account.state.twoFactor.method == "app"
          ? { required: { method: "app" }, factorAccount: account.state.account }
          : { required: { method: "email" } })),
      ...(events?.length && { events }),
      ...(claims && { claims }),
    },
  });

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

    // What the session proved is another account's than this username's:
    // the same check `accepted` makes, before anything more is asked for or
    // written.
    if (proof.state.upgrade.account.root != accountRoot) throw credentials();

    // A proof whose merge went stale is ended, and the session is as it was:
    // the password is proved again.
    let again = proof.state.outcome == "stale-merge";

    // A proof that asked for a second one is answered with that challenge
    // again. It is proved again instead when that challenge can no longer
    // sign anyone in: its code expired or was answered wrong too many times,
    // or its answer ended in a refusal. And when the account has stopped
    // asking for a second proof since: the new proof then asks for none.
    if (proof.state.outcome == "next-factor") {
      if (!account.state.twoFactor?.enabled) again = true;
      else
        try {
          pickedUp = await owed();
        } catch (error) {
          if (error.publicInfo?.reason != "factor-spent") throw error;
          again = true;
        }
    }

    // The password is right again, so it is proved again, with the merge as
    // `session.save` has just worked it out and with whatever second proof
    // the account asks for now, on a new challenge. Numbered, after the
    // pickup, so it is written only if nothing else was since the proof was
    // read. The store drops how the old proof ended when it saves the new
    // one, so a request that reads the new proof before it is finished
    // carries on from it and proves nothing a third time.
    if (again) {
      const number = proof.lastEventNumber + 2;
      await logEventsFn([prove(number)]);
      return accepted(proof, number);
    }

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
    // Written before anything else, and here, not handed back to be written,
    // so that a refused number can be answered below.
    await logEventsFn([prove(0)]);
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

  return accepted(undefined, 0);
};
