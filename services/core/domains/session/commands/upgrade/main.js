import deps from "./deps.js";

// Writes references into the session and signs nothing. A caller that needs
// the token for the new context asks `session.access` once this is written.
export default async ({ payload, context, aggregateFn, logEventsFn }) => {
  // If there's nothing to upgrade to, dont save events.
  if (!Object.keys(payload).length) return;

  const upgrade = async () => {
    // Get the aggregate for this session.
    const sessionAggregate = await aggregateFn(context.session.root);

    // Make sure the session isn't terminated.
    if (sessionAggregate.state.terminated)
      throw deps.badRequestError.message("This session is terminated.");

    await logEventsFn([
      {
        root: context.session.root,
        action: "upgrade",
        // Numbered, like every session event, so the session's count is
        // never behind when the next command numbers its own.
        correctNumber: sessionAggregate.lastEventNumber + 1,
        payload,
      },
    ]);
  };

  // Another writer can take the session's next number between the read and
  // the write. When that was the same step of the same work, sent by a
  // request and by its event's notice at one moment, the second try finds the
  // first's event by the idempotency value both sent and the store adds
  // nothing. Read again once; a second refusal is the caller's to see.
  await upgrade().catch((error) => {
    if (error.statusCode != 412) throw error;
    return upgrade();
  });

  return {
    // The new context of the session is appended to the current context.
    response: { context: { ...context, ...payload } },
    statusCode: 202,
  };
};
