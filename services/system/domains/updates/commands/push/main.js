import deps from "./deps.js";

// The channel is built here, never taken from the caller. A request through
// the gateway carries the context of a node's key, and can only reach channels
// of the network that key was made for. Internal requests have no context and
// belong to this network.
//
// The name's format has one owner, which refuses parts it can't write
// unambiguously: a comma, a dot, a missing network. Those are the caller's
// mistake.
const channelFor = ({ payload, context }) => {
  try {
    return deps.channelName({
      name: payload.name,
      network: context ? context.network : process.env.NETWORK,
      context: payload.context,
      key: payload.key,
      principal: payload.principal,
    });
  } catch (error) {
    if (error instanceof TypeError)
      throw deps.badRequestError.message("This channel isn't valid.");
    throw error;
  }
};

// Pushpin answers a publish at once: it only queues the item.
const PUBLISH_TIMEOUT = 5000;

export default async ({ payload, context }) => {
  const channel = channelFor({ payload, context });

  // Pushpin writes the content, as it is, to every stream held on the
  // channel. It keeps nothing: a client that isn't connected misses it.
  const { statusCode } = await deps.post(process.env.PUSHPIN_PUBLISH_URL, {
    body: {
      items: [
        {
          channel,
          formats: {
            "http-stream": {
              content: `data: ${JSON.stringify({
                ...(payload.view && { view: payload.view }),
                id: payload.id,
                trace: payload.trace,
                type: payload.type,
              })}\n\n`,
            },
          },
        },
      ],
    },
    timeout: PUBLISH_TIMEOUT,
  });

  // The request library hands back a refusal instead of throwing it.
  if (statusCode < 200 || statusCode >= 300)
    throw new Error(`Pushpin refused the publish with ${statusCode}.`);
};
