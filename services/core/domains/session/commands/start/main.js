import { MILLISECONDS_IN_DAY } from "@blossm/duration-consts";

const NINETY_DAYS = 90 * MILLISECONDS_IN_DAY;
const MAX_AGENT_LENGTH = 512;

import deps from "./deps.js";

export default async ({ payload, context = {}, readFactFn }) => {
  if (
    typeof payload?.device?.agent === "string" &&
    payload.device.agent.length > MAX_AGENT_LENGTH
  ) {
    throw deps.badRequestError.message("Device agent is too long.");
  }
  // A session for another network is started by that network's node: by its
  // connection, whose token names the key that opened it, or by a session
  // that was itself started this way, whose token names that key as its
  // `origin`. This route asks for no token, so none of a strict route's
  // checks have run: the key is checked here, on every such start, with
  // nothing remembered. `key.valid` owns what a good key is and answers only
  // that, about the `origin` of the context it is sent. A token for another network that names neither is checked the
  // same, and has no key to be good. One answer for every start refused.
  const inherits = context.network && context.network != process.env.NETWORK;
  const key = "key" in context ? context.key : context.origin;
  if ("key" in context || inherits) {
    const read = await readFactFn({
      name: "valid",
      domain: "key",
      service: "system",
      context: { origin: key },
    });
    if (read?.body?.valid !== true)
      throw deps.invalidCredentialsError.message("This key isn't valid.");
  }

  // Create the root for this session.
  const root = deps.uuid();
  
  // This context will be attached to the session token.
  const newContext = {
    // If the current session has a network, use it in continuation of that session. Else use this service's network.
    network: context.network || process.env.NETWORK,
    // This session will be attached to the context..
    session: {
      root,
      service: process.env.SERVICE,
      network: process.env.NETWORK,
    },
    // The device will be attached to the context.
    device: payload.device,
    // The key another network's session comes from: its root and nothing
    // else. Every token signed for this session carries it on, and a start
    // from one of them checks it again. Not called `key`, which would make
    // a person's token read as a node's.
    ...(inherits && { origin: { root: key.root } }),
  };

  // Create a long-lived token that'll last 90 days.
  const token = await deps.createJwt({
    options: {
      // The issuer is this service.
      issuer: `${process.env.DOMAIN}.${process.env.SERVICE}.${process.env.NETWORK}/start`,
      // The audience that the token is valid for is this service's network and the network of the current session if it exists.
      // This allows the token to access `core` services as well as application services if they're on a different network.
      audience: [
        // The network of this service.
        process.env.NETWORK,
        ...(inherits ? [context.network] : []),
      ],
      expiresIn: NINETY_DAYS,
    },
    payload: {
      context: newContext,
    },
    // The newest enabled version of the key, named in the token.
    ...(await deps.signer({
      ring: "jwt",
      key: "access",
      location: "global",
      project: process.env.GCP_PROJECT,
    })),
  });

  return {
    events: [
      {
        root,
        action: "start",
        payload,
        correctNumber: 0,
      },
    ],
    response: {
      context: newContext,
      receipt: {
        session: {
          root,
          service: process.env.SERVICE,
          network: process.env.NETWORK,
        },
      },
    },
    // Set the access token.
    tokens: [
      {
        // The network will be the `domain` of the access token. Browsers use the `domain` to only send cookies to the same domain.
        network: context.network || process.env.NETWORK,
        type: "access",
        value: token,
      },
    ],
  };
};
