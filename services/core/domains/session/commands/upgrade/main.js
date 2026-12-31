import deps from "./deps.js";

// How many times the write is tried when the session's number keeps being
// taken. After that the refusal is the caller's to see.
const tries = 3;

// Writes references into the session and signs nothing. A caller that needs
// the token for the new context asks `session.access` once this is written.
export default async ({ payload, context, aggregateFn, logEventsFn }) => {
  // If there's nothing to upgrade to, dont save events.
  if (!Object.keys(payload).length) return;

  // Another writer can take the session's next number between the read and
  // the write: the same step of the same work, sent by a request and by its
  // event's notice at one moment, or another command on the session. So the
  // session is read again after a refused number, and everything below is
  // decided again from what it holds then.
  for (let attempt = 1; ; attempt++) {
    // Get the aggregate for this session.
    const { state, lastEventNumber } = await aggregateFn(context.session.root);

    // The session already holds every reference asked for, so there is
    // nothing to write. This comes before the check below: it answers for an
    // upgrade that was written while the session was open, and writes
    // nothing to one that has been terminated since.
    if (
      Object.keys(payload).every((key) =>
        deps.isDeepStrictEqual(payload[key], state[key])
      )
    )
      break;

    // A session that has an account keeps it. This is the one place a
    // session is given an account, so it is the one place that says so: a
    // sign-in with an email, with a password and a registration all end
    // here. Decided from the stored session and never from a token, and
    // decided again each time the session is read. It comes before the
    // check below, so that a refusal stays the same once the session ends.
    if (
      payload.account &&
      state.account &&
      !deps.isDeepStrictEqual(payload.account, state.account)
    )
      throw deps.conflictError.message("This session already has an account.", {
        info: { reason: "session-has-account" },
      });

    // A session that already holds an account and principal keeps that
    // principal too, so a stale pre-signin upgrade cannot swap it out.
    if (
      payload.principal &&
      state.account &&
      state.principal &&
      !deps.isDeepStrictEqual(payload.principal, state.principal)
    )
      throw deps.conflictError.message("This session already has an account.", {
        info: { reason: "session-has-account" },
      });

    // Make sure the session isn't terminated.
    if (state.terminated)
      throw deps.badRequestError.message("This session is terminated.", {
        // What a caller tells this refusal by.
        info: { reason: "session-terminated" },
      });

    // Record the account's current credentialVersion on the session when an
    // account is attached so later password or 2FA changes revoke sibling sessions.
    let eventPayload = payload;
    if (payload.account?.root) {
      const accountAggregate = await aggregateFn(payload.account.root, {
        domain: "account",
        service: payload.account.service,
        network: payload.account.network,
        notFoundThrows: false,
      });
      eventPayload = {
        ...payload,
        credentialVersion: accountAggregate?.state?.credentialVersion ?? 0,
      };
    }

    try {
      await logEventsFn([
        {
          root: context.session.root,
          action: "upgrade",
          // Numbered, like every session event, so the session's count is
          // never behind when the next command numbers its own.
          correctNumber: lastEventNumber + 1,
          payload: eventPayload,
        },
      ]);
      break;
    } catch (error) {
      if (error.statusCode != 412 || attempt == tries) throw error;
    }
  }

  return {
    // The new context of the session is appended to the current context.
    response: { context: { ...context, ...payload } },
    statusCode: 202,
  };
};
