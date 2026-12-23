import {
  MILLISECONDS_IN_DAY,
  MILLISECONDS_IN_MINUTE,
  SECONDS_IN_MINUTE,
} from "@blossm/duration-consts";

const ACCESS_TTL_MINUTES = 15;
const ACCESS_TTL_MS = ACCESS_TTL_MINUTES * MILLISECONDS_IN_MINUTE;
const ACCESS_TTL_SECONDS = ACCESS_TTL_MINUTES * SECONDS_IN_MINUTE;
const REFRESH_TTL_MS = 90 * MILLISECONDS_IN_DAY;
const MAX_AGENT_LENGTH = 512;

import deps from "./deps.js";

const sha256 = (value) =>
  deps.createHash("sha256").update(value).digest("hex");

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
  // that, about the `origin` of the context it is sent. A token for another
  // network that names neither is checked the same, and has no key to be good.
  // One answer for every start refused.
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
  const sessionNetwork = context.network || process.env.NETWORK;
  const origin = inherits ? { root: key.root } : undefined;

  // This context will be attached to the short-lived access token.
  const newContext = {
    network: sessionNetwork,
    session: {
      root,
      service: process.env.SERVICE,
      network: process.env.NETWORK,
    },
    device: payload.device,
    // The key another network's session comes from: its root and nothing
    // else. Every token signed for this session carries it on, and a start or
    // refresh from one of them checks it again. Not called `key`, which would
    // make a person's token read as a node's.
    ...(origin && { origin }),
  };

  // Single-use opaque refresh secret, stored only as its SHA-256 hash.
  const refreshSecret = deps.randomBytes(32).toString("base64url");
  const refreshToken = `s_${root}_${refreshSecret}`;
  const refreshHash = sha256(refreshToken);
  const refreshExpires = new Date(Date.now() + REFRESH_TTL_MS).toISOString();

  // Create a short-lived ML-DSA-65 Bearer access token (15 minutes).
  const token = await deps.createJwt({
    options: {
      issuer: `https://${`f.${process.env.NETWORK}`}`,
      // Valid for this core network and the application network if different.
      audience: [
        process.env.NETWORK,
        ...(inherits ? [context.network] : []),
      ],
      expiresIn: ACCESS_TTL_MS,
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
        payload: {
          ...payload,
          network: sessionNetwork,
          ...(origin && { origin }),
          refreshHash,
          refreshExpires,
          refreshGeneration: 0,
        },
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
      accessToken: token,
      expiresIn: ACCESS_TTL_SECONDS,
      tokenType: "Bearer",
      // Browsers hold the refresh token strictly in an HttpOnly SameSite=Strict
      // cookie; non-browser clients (mobile, API, AI agents) receive it in JSON.
      ...(payload.device?.platform !== "browser" && { refreshToken }),
    },
    // Set the opaque refresh token cookie (SameSite=Strict, 90-day TTL).
    tokens: [
      {
        network: sessionNetwork,
        type: "refresh",
        value: refreshToken,
        expires: refreshExpires,
        sameSite: "strict",
      },
    ],
  };
};
