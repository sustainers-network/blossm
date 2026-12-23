import deps from "./deps.js";

// Wrong codes or passwords allowed before a challenge stops accepting
// answers. An accepted answer can be asked for again as many times.
const maxFailedAttempts = 5;

const rule = "answer.challenge.core";

// How many times a right answer is written when the challenge's number keeps
// being taken. After that the refusal is the caller's to see.
const tries = 3;

// How an answer ends when it cannot go on as its challenge was issued, and
// what the person is then answered: carried events that were refused for
// good, by this command's own names for it, and a session that
// `session.upgrade` refuses for good, by the reason it gives.
const refused = {
  "stale-merge": () =>
    deps.invalidArgumentError.message(
      "This sign-in is out of date. Ask for a new code.",
      { info: { reason: "stale-merge" } }
    ),
  // Said as `account.add-email` says it of an address another account has,
  // and never with the address.
  "identity-taken": () =>
    deps.conflictError.message(
      "This email isn't available. Ask for a new code.",
      { info: { reason: "email-unavailable" } }
    ),
  "stale-account": () =>
    deps.invalidArgumentError.message(
      "This account changed after the code was sent. Ask for a new code.",
      { info: { reason: "stale-account" } }
    ),
  "session-has-account": () =>
    deps.conflictError.message("This session already has an account.", {
      info: { reason: "session-has-account" },
    }),
  "session-terminated": () =>
    deps.badRequestError.message("This session is terminated.", {
      info: { reason: "session-terminated" },
    }),
  // The code that answered was used for the account at the same moment
  // elsewhere, or stopped being one of the account's before its use was
  // written.
  "factor-replayed": () =>
    deps.conflictError.message(
      "This code was just used. Sign in again with the next one.",
      { info: { reason: "factor-replayed" } }
    ),
};

// Whether what was sent answers the challenge. Most are answered with the
// code mailed for them. One made for the second proof of a sign-in that
// began with a code is answered with the password of the account it signs
// in to, read here. bcrypt reads only the first 72 bytes, so a longer
// password that starts with the right one would compare as right: it is
// compared all the same, for the time that takes, and is wrong. An answer of
// the other kind, or none, is a wrong one.
//
// One made for an account whose second proof is an authenticator app is
// answered with a code from the app or a recovery code. The command that
// owns those says whether it is right, and what the account is then to
// keep so that the code is accepted once: that event is what a right answer
// is here, as `factor`. Once the challenge is answered, what is sent again
// is compared with a slow hash of the code that answered, kept on the
// answer: the code itself is kept nowhere, and has been used.
const answers = async ({ payload, state, root: challenge, aggregateFn, commandFn }) => {
  if (state.method == "app") {
    const { code } = payload;
    if (typeof code != "string") return false;
    if (state.answered)
      return typeof state.proof == "string" && deps.compare(code, state.proof);

    const { root, service } = state.factorAccount;
    try {
      const {
        body: { number, proof },
      } = await commandFn({
        domain: "account",
        name: "verify-authenticator",
        payload: { code },
        options: { account: root },
      });
      return {
        factor: {
          domain: "account",
          service,
          root,
          correctNumber: number,
          action: proof.action,
          // The account keeps which challenge's answer last used a code, so
          // that a second run of that answer knows the use as its own.
          payload: { ...proof.payload, factorChallenge: challenge },
        },
      };
    } catch (error) {
      if (error.publicInfo?.reason != "wrong") throw error;
      return false;
    }
  }

  if (state.method != "password")
    return (
      typeof payload.code == "string" &&
      typeof state.code == "string" &&
      deps.compare(payload.code, state.code)
    );

  const { password } = payload;
  const account = await aggregateFn(state.upgrade.account.root, {
    domain: "account",
  });
  return (
    typeof password == "string" &&
    typeof account.state.password == "string" &&
    (await deps.compare(password, account.state.password)) &&
    Buffer.byteLength(password) <= 72
  );
};

// The second proof an answered challenge asks for before anyone is signed
// in. The one place that says what an account asks for after a mailed code.
//
// A challenge that was issued with one asks for that: a recovery, whose
// mailed code is followed only by an app's. A sign-in's mailed code names
// the account it signs in to (`factorAccount`), and that account is read
// now, as the code is accepted and not as it was mailed, so that a second
// proof turned on in between is asked for: a code from the account's
// authenticator app, or its password. A challenge that is itself a second
// proof asks for nothing more.
const asked = async ({ state, aggregateFn }) => {
  const { required, factorAccount, method } = state;
  if (required || method != "email" || !factorAccount) return required;

  const {
    state: { twoFactor },
  } = await aggregateFn(factorAccount.root, { domain: "account" });
  return twoFactor?.enabled
    ? { method: twoFactor.method == "app" ? "app" : "password" }
    : undefined;
};

// Whether the code whose use `factor` records can no longer be used for the
// account as it is now: its step is not later than the last one accepted,
// its recovery code is no longer one the account keeps, or the account's
// second proof is no longer the app the code was checked against: it is
// off, or another app was set up since, which the code was never checked
// against.
const used = (
  { action, payload },
  { twoFactor, authenticatorId, totpStep, recoveryCodes }
) =>
  !twoFactor.enabled ||
  twoFactor.method != "app" ||
  payload.authenticatorId != authenticatorId ||
  (action == "use-recovery-code"
    ? !recoveryCodes.includes(payload.recoveryCode)
    : payload.totpStep <= totpStep);

// What a wrong answer is told, by how the challenge is answered.
const wrong = ({ method }) =>
  deps.invalidArgumentError.message(
    method == "password" ? "This password is wrong." : "This code is wrong.",
    { info: { reason: "wrong" } }
  );

// A step with a numbered event is refused whole when that number is taken.
const numbered = (events) =>
  events.some((event) => event.correctNumber != undefined);

// How an answer ends when the numbered events it carried are refused, which
// they will be on every try: a number once taken stays taken. Answers nothing
// when the events need not be written after all.
//
// In the principal store they are a merge, numbered from the session's
// principal as it was when the merge was worked out, and that principal has
// changed since. In the account store, an event numbered 0 claims a root
// worked out from an email, and the rest are numbered from an account as it
// was when the challenge was issued: either the email was given an account
// first, or that account has changed since.
const lost = async (carried, aggregateFn) => {
  const [{ domain }] = carried;
  if (domain != "account") return "stale-merge";

  const claim = carried.find(({ correctNumber }) => correctNumber === 0);
  const holder =
    claim &&
    (await aggregateFn(claim.root, { domain, notFoundThrows: false }));
  if (!holder) return "stale-account";

  // The address is attached to this very account already, by another code
  // for it: there is nothing left to write and nothing to refuse.
  if (
    claim.action == "claim-email" &&
    holder.state.account.root == claim.payload.account.root
  )
    return;

  return "identity-taken";
};

// Run because a challenge's `answer` event was saved: by the request that saved
// it, before it answers, and by that event's notice until the work is stored as
// done. `operation.source` is the stored event and `operation.id` its hash.
// Everything written is taken from that event, so a second run writes the
// same. No token is signed here: a notice has nobody to hand one to.
const complete = async ({
  operation: { id, source },
  context,
  aggregateFn,
  commandFn,
  logEventsFn,
}) => {
  const {
    events = [],
    groupTransfers = [],
    upgrade,
    required,
    factor,
  } = source.payload;

  const done = (outcome, given) => ({
    events: [
      {
        action: "complete",
        root: source.headers.root,
        // Not numbered: a pickup can be written to the challenge while this
        // work runs. The step keeps it once all the same.
        // References only.
        payload: { source: id, outcome, ...given },
      },
    ],
  });

  // The account asks for a second proof before anyone is signed in to it.
  // Nothing the challenge carried is written and the session is given
  // nothing: all of it goes to the second challenge, which the request makes
  // once this is stored, and is written when that one is answered.
  if (required) return done("next-factor");

  // The use of the code that answered, written to the account before
  // anything else: the step of an authenticator app's code, or the recovery
  // code that was used, with this challenge's root. Numbered from the
  // account as the code was checked against it, in a step named after that
  // number.
  //
  // The number can be taken (412) by something that did not use the code: a
  // password replaced at the same moment, say. The account is then read
  // again. If it names this challenge, the other run of this same answer
  // wrote the use, and this run carries on. If the code can no longer be
  // used, something else used it, and that is recorded as how the answer
  // ended, with nothing else written. Otherwise the use is written at the
  // account's next number, as often as it takes: each time round another
  // event was written to the account, and nothing else bounds it.
  if (factor)
    for (let use = factor; ; )
      try {
        await logEventsFn([use], { step: `factor:${use.correctNumber}` });
        break;
      } catch (error) {
        if (error.statusCode != 412) throw error;
        const account = await aggregateFn(factor.root, { domain: "account" });
        if (account.state.factorChallenge == source.headers.root) break;
        if (used(factor, account.state)) return done("factor-replayed");
        use = { ...factor, correctNumber: account.lastEventNumber + 1 };
      }

  // The events the challenge carried, one step for each store they go to. A
  // store with a numbered event goes first: the session principal giving up
  // its roles in an account merge, numbered from when the merge was worked
  // out, or the account store claiming an email or writing to an account as
  // it was when the challenge was issued. No challenge carries both. The
  // rest follow in the order of their names.
  const stores = Object.entries(
    Object.groupBy(events, ({ service, domain }) => `${service}.${domain}`)
  ).sort(
    ([a, x], [b, y]) => numbered(y) - numbered(x) || (a < b ? -1 : 1)
  );

  for (const [index, [store, carried]] of stores.entries()) {
    try {
      await logEventsFn(carried, { step: `carried:${store}` });
    } catch (error) {
      // A number the step asked for is taken, and not by this step: its
      // store answers a second run of the same step with what the first
      // wrote. So what the challenge was to write is out of date and will
      // stay so. The store wrote none of the step's events, and nothing else
      // has been written. Recorded as how this answer ended, so that it is
      // not tried forever.
      if (index || !numbered(carried) || error.statusCode != 412) throw error;
      const outcome = await lost(carried, aggregateFn);
      if (outcome) return done(outcome);
    }
  }

  // The session principal's place in each group it was in is moved to the
  // account's principal, by the command that owns who is in a group: one
  // step for each group. It moves what is held in the group now, so a place
  // lost since the merge was worked out is not handed on, and a second run
  // finds nothing left to move.
  for (const { group, from, to } of groupTransfers)
    await commandFn({
      domain: "group",
      name: "change-principals",
      root: group.root,
      options: { operation: "move", from, to },
      step: `group-move:${group.root}`,
    });

  // Writes the session's new principal and account. It signs nothing.
  if (upgrade)
    try {
      await commandFn({
        domain: "session",
        name: "upgrade",
        payload: upgrade,
        step: "session-upgrade",
      });
    } catch (error) {
      // The session was given another account after the challenge was
      // issued, and keeps it, or it has ended. Neither will change, so it is
      // recorded as how this answer ended and not tried forever. What the
      // challenge carried is written by now: an account registered by it is
      // whole, and is signed in to from another session.
      const reason = error.publicInfo?.reason;
      if (!Object.hasOwn(refused, reason)) throw error;
      return done(reason);
    }

  const { principal, account } = upgrade || {};
  return done("completed", {
    ...(context.session && { session: context.session }),
    ...(principal && { principal }),
    ...(account && { account }),
  });
};

export default async ({
  operation,
  payload,
  context,
  aggregateFn,
  commandFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (operation)
    return complete({ operation, context, aggregateFn, commandFn, logEventsFn });

  // Get the root from the challenge context.
  const root = context.challenge.root;

  // Whether this request's code has been compared and found right. For a
  // code of an authenticator app it is then what the account is to keep.
  let right = false;
  // Whether the second proof the challenge asks for has been read, which
  // it is once the code is right, and what it is.
  let read = false;
  let required;

  // The challenge is read again when the answer's number was taken, and
  // everything below is decided again from what it holds then.
  for (let attempt = 1; ; attempt++) {
    // Look for the challenge being answered.
    const challengeAggregate = await aggregateFn(root);
    const { state } = challengeAggregate;

    // What an accepted answer is answered with, the first time and every time
    // it is asked again. `thenFn` runs once the work above is stored as done,
    // whoever did it, and `completion` is that stored `complete` event.
    const accepted = {
      statusCode: 202,
      thenFn: async ({ completion }) => {
        const { outcome, principal, account } = completion.payload;

        if (Object.hasOwn(refused, outcome)) throw refused[outcome]();

        // The second proof's challenge, made on a root worked out from this
        // one, or picked up when this answer is asked for again. Its token
        // takes the place of this challenge's, and no access token is signed.
        if (outcome == "next-factor") {
          const {
            body: { _tokens, receipt, required },
          } = await commandFn({
            domain: "challenge",
            name: "issue-factor",
            options: { proof: root },
          });
          return { response: { receipt, required }, tokens: _tokens };
        }

        // Revoke the challenge token. Sent only with the answer, so a request
        // that fails keeps its cookie and can ask again.
        const revoke = [
          { type: "challenge", network: context.network || process.env.NETWORK },
        ];

        // If the context wasn't upgraded, no need to return a token.
        if (!principal && !account) return { revoke };

        // Sign a token for the session as it is now stored. Nothing is written,
        // so asking again signs another for the same session and expiry.
        const {
          body: {
            _tokens,
            context: newContext,
            accessToken,
            expiresIn,
            tokenType,
          },
        } = await commandFn({
          domain: "session",
          name: "access",
          context: {
            ...context,
            ...(principal && { principal }),
            ...(account && { account }),
          },
          claims: state.claims,
        });

        return {
          response: {
            context: newContext,
            ...(accessToken && { accessToken, expiresIn, tokenType }),
          },
          ...(_tokens && { tokens: _tokens }),
          revoke,
        };
      },
    };

    // An answer that was already accepted is picked up where it is: by a caller
    // that never got its answer, or whose request failed partway. The code or
    // password is compared again, and its expiry and the count of wrong ones
    // before the answer no longer matter.
    if (state.answered) {
      // This request's code was compared and found right, and another
      // request with the right code took the answer's number. The stored
      // answer is of the same challenge and sets off the same work, so this
      // one carries on from it, and uses none of the pickups.
      if (right)
        return {
          afterCommit: { rule, event: { root, number: state.answerNumber } },
          ...accepted,
        };

      // An accepted answer is asked for again a few times at most, right code
      // or wrong, so its code can't be found by trying them all.
      if ((state.pickupAttempts || 0) >= maxFailedAttempts)
        throw deps.invalidArgumentError.message(
          "This sign-in could not be recovered. Ask for a new code.",
          {
            info: { reason: "pickup-attempts" },
          }
        );

      // Count this try before the code is compared. The event is numbered, so
      // tries at the same moment compete for one slot, and one that doesn't get
      // it fails on the event number without a comparison.
      await logEventsFn([
        {
          root,
          action: "pickup",
          correctNumber: challengeAggregate.lastEventNumber + 1,
          payload: {
            // Distinct tries must reach the event-number check even when the
            // caller reuses an idempotency key.
            attemptId: generateRootFn(),
          },
        },
      ]);

      if (!(await answers({ payload, state, root, aggregateFn, commandFn })))
        throw wrong(state);
      return {
        afterCommit: { rule, event: { root, number: state.answerNumber } },
        ...accepted,
      };
    }

    // Make sure the challenge isn't expired. This comes before the code is
    // compared so an expired challenge says nothing about the code.
    const expiresAt = Date.parse(state.expires);
    if (Number.isNaN(expiresAt) || expiresAt <= Date.now())
      throw deps.invalidArgumentError.message(
        ["password", "app"].includes(state.method)
          ? "This sign-in expired. Start it again."
          : "This code expired.",
        { info: { reason: "expired" } }
      );

    // Make sure the code hasn't been guessed wrong too many times.
    if ((state.attempts || 0) >= maxFailedAttempts)
      throw deps.invalidArgumentError.message(
        state.method == "password"
          ? "Too many passwords have been tried. Start the sign-in again."
          : state.method == "app"
          ? "Too many codes have been tried. Start the sign-in again."
          : "This code has been tried too many times.",
        {
          info: { reason: "attempts" },
        }
      );

    // Make sure the code is correct. A code found right is not compared
    // again when the answer's number was taken: the challenge's code does
    // not change.
    if (!right) {
      right = await answers({ payload, state, root, aggregateFn, commandFn });
      // A second proof answered right takes back what
      // `challenge.issue-factor` counted when it made this challenge, so
      // that only second proofs left unanswered or answered wrong use that
      // limit up. Taken back by `challenge.requests`, by the id the
      // challenge keeps, before anything else is written: if it cannot be,
      // the request fails and nothing is answered while it stays counted.
      if (right && state.factorFlow)
        await commandFn({
          domain: "challenge",
          name: "requests",
          options: { operation: "release", reservation: state.factorFlow },
        });
    }
    if (!right) {
      // Record the failed attempt before saying the code is wrong. The event is
      // numbered, so concurrent guesses compete for one slot and a guess that
      // isn't recorded fails on the event number without learning anything.
      await logEventsFn([
        {
          root,
          action: "fail",
          correctNumber: challengeAggregate.lastEventNumber + 1,
          payload: {
            // Distinct attempts must reach the event-number check even when the
            // caller reuses an idempotency key.
            attemptId: generateRootFn(),
          },
        },
      ]);
      throw wrong(state);
    }

    const { factor } = right;
    if (!read) {
      required = await asked({ state, aggregateFn });
      read = true;
    }
    // An event the challenge carried for the same account, numbered from
    // the account as the code's use is: the use is written first, so that
    // event's number is the one after. One numbered from an earlier state
    // of the account is left as it is, and is refused.
    const carried = state.events?.map((event) =>
      factor &&
      event.domain == factor.domain &&
      event.root == factor.root &&
      event.correctNumber == factor.correctNumber
        ? { ...event, correctNumber: event.correctNumber + 1 }
        : event
    );

    const answerNumber = challengeAggregate.lastEventNumber + 1;

    try {
      // The answer, written before anything else. It holds everything the
      // work above needs, and never the code. Written here and not handed
      // back to be written, so that a refused number can be answered below.
      await logEventsFn([
        {
          root,
          action: "answer",
          correctNumber: answerNumber,
          payload: {
            answered: deps.stringDate(),
            answerNumber,
            ...(carried && { events: carried }),
            ...(state.groupTransfers && {
              groupTransfers: state.groupTransfers,
            }),
            ...(factor && {
              factor,
              // For a caller that never got its answer and sends the code
              // again: a slow hash of it, never the code.
              proof: await deps.hash(payload.code),
            }),
            ...(required && { required }),
            ...(state.upgrade && { upgrade: state.upgrade }),
            ...(state.claims && { claims: state.claims }),
          },
        },
      ]);

      return {
        // The work above runs for the stored answer before the request answers.
        afterCommit: { rule, event: { root, number: answerNumber } },
        ...accepted,
      };
    } catch (error) {
      // The number was taken by another request for this challenge at the
      // same moment: a right answer, which the next reading shows as
      // answered, or a wrong guess, after which the expiry and the count of
      // wrong codes are checked again before the answer is written at the
      // next number.
      if (error.statusCode != 412 || attempt == tries) throw error;
    }
  }
};
