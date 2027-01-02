import deps from "./deps.js";

// How many times the write is tried when the session's number keeps being
// taken. After that the refusal is the caller's to see.
const tries = 3;

export default async ({ context, aggregateFn, logEventsFn }) => {
  // Another command on the session can take its next number between the read
  // and the write, so the session is read again after a refused number.
  for (let attempt = 1; ; attempt++) {
    // Get the aggregate for this session.
    const sessionAggregate = await aggregateFn(context.session.root);

    // Make sure the session isn't already terminated.
    if (sessionAggregate.state.terminated)
      throw deps.badRequestError.message(
        "This session has already been terminated.",
      );

    try {
      await logEventsFn([
        // Terminate the session.
        {
          root: context.session.root,
          action: "terminate",
          // Numbered, so it is written before the command answers. A queued
          // event would leave the session usable for a moment after logout.
          correctNumber: sessionAggregate.lastEventNumber + 1,
          payload: { terminated: deps.stringDate() },
        },
      ]);
      break;
    } catch (error) {
      if (error.statusCode != 412 || attempt == tries) throw error;
    }
  }

  return {
    statusCode: 202,
    // Revoke the session's refresh cookie on the network.
    revoke: [
      {
        type: "refresh",
        network: context.network || process.env.NETWORK,
        sameSite: "strict",
      },
    ],
  };
};
