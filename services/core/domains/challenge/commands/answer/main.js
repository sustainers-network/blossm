import deps from "./deps.js";

// Wrong codes allowed before a challenge stops accepting answers. An accepted
// answer can be asked for again as many times.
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
};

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
  const { events = [], upgrade } = source.payload;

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

  // Whether this request's code has been compared and found right.
  let right = false;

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
      // Revoke the challenge token. Sent only with the answer, so a request
      // that fails below keeps its cookie and can ask again.
      revoke: [
        { type: "challenge", network: context.network || process.env.NETWORK },
      ],
      thenFn: async ({ completion }) => {
        const { outcome, principal, account } = completion.payload;

        if (Object.hasOwn(refused, outcome)) throw refused[outcome]();

        // If the context wasn't upgraded, no need to return a token.
        if (!principal && !account) return;

        // Sign a token for the session as it is now stored. Nothing is written,
        // so asking again signs another for the same session and expiry.
        const {
          body: { _tokens, context: newContext },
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
          response: { context: newContext },
          tokens: _tokens,
        };
      },
    };

    // An answer that was already accepted is picked up where it is: by a caller
    // that never got its answer, or whose request failed partway. The code is
    // compared again, and its expiry and the count of wrong codes before the
    // answer no longer matter.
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

      if (!(await deps.compare(payload.code, state.code)))
        throw deps.invalidArgumentError.message("This code is wrong.", {
          info: { reason: "wrong" },
        });
      return {
        afterCommit: { rule, event: { root, number: state.answerNumber } },
        ...accepted,
      };
    }

    // Make sure the challenge isn't expired. This comes before the code is
    // compared so an expired challenge says nothing about the code.
    const expiresAt = Date.parse(state.expires);
    if (Number.isNaN(expiresAt) || expiresAt <= Date.now())
      throw deps.invalidArgumentError.message("This code expired.", {
        info: { reason: "expired" },
      });

    // Make sure the code hasn't been guessed wrong too many times.
    if ((state.attempts || 0) >= maxFailedAttempts)
      throw deps.invalidArgumentError.message(
        "This code has been tried too many times.",
        {
          info: { reason: "attempts" },
        }
      );

    // Make sure the code is correct. A code found right is not compared
    // again when the answer's number was taken: the challenge's code does
    // not change.
    if (!right && !(await deps.compare(payload.code, state.code))) {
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
      throw deps.invalidArgumentError.message("This code is wrong.", {
        info: { reason: "wrong" },
      });
    }

    right = true;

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
            ...(state.events && { events: state.events }),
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
