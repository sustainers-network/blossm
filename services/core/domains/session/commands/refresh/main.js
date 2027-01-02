import {
  MILLISECONDS_IN_DAY,
  MILLISECONDS_IN_MINUTE,
  SECONDS_IN_MINUTE,
} from "@blossm/duration-consts";

import deps from "./deps.js";

const ACCESS_TTL_MINUTES = 15;
const ACCESS_TTL_MS = ACCESS_TTL_MINUTES * MILLISECONDS_IN_MINUTE;
const ACCESS_TTL_SECONDS = ACCESS_TTL_MINUTES * SECONDS_IN_MINUTE;
const REFRESH_TTL_MS = 90 * MILLISECONDS_IN_DAY;
const MAX_PREVIOUS_HASHES = 20;

// How many times the compromise write is tried when the session's number
// keeps being taken. After that the refusal is the caller's to see.
const tries = 3;

const TOKEN_PATTERN = /^s_([A-Za-z0-9-]+)_([A-Za-z0-9_-]{32,})$/;

const sha256 = (value) =>
  deps.createHash("sha256").update(value).digest("hex");

const equalHash = (a, b) => {
  if (typeof a != "string" || typeof b != "string" || a.length !== b.length)
    return false;
  return deps.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
};

// Exchanges a single-use opaque refresh token (`s_<sessionRoot>_<secret>`) for
// a fresh 15-minute ML-DSA-65 Bearer access token and a newly rotated 90-day
// refresh token. Presenting a previously rotated token immediately marks the
// session compromised and terminated, rejecting the request with 401.
export default async ({
  token,
  options: { tokenSource } = {},
  aggregateFn,
  logEventsFn,
  readFactFn,
}) => {
  const match = typeof token == "string" ? TOKEN_PATTERN.exec(token) : null;
  if (!match)
    throw deps.invalidCredentialsError.message("This refresh token isn't valid.");

  const sessionRoot = match[1];
  const sessionAggregate = await aggregateFn(sessionRoot, {
    notFoundThrows: false,
  });
  if (!sessionAggregate)
    throw deps.invalidCredentialsError.message("This refresh token isn't valid.");

  const { state, lastEventNumber } = sessionAggregate;
  if (state.terminated || state.compromised)
    throw deps.invalidCredentialsError.message("This session is no longer active.");

  const presentedHash = sha256(token);

  // Reuse detection: if an already-rotated refresh token is presented again,
  // assume theft and permanently compromise + terminate the session.
  const previous = Array.isArray(state.previousRefreshHashes)
    ? state.previousRefreshHashes
    : [];
  if (previous.some((oldHash) => equalHash(oldHash, presentedHash))) {
    const nowIso = new Date().toISOString();
    // Another writer can take the session's next number first. The reuse is
    // already decided, so after a refused number only the number and the
    // session's end are read again: a rotation in between can push the
    // presented hash out of the stored list, and must not clear the theft.
    let correctNumber = lastEventNumber + 1;
    for (let attempt = 1; ; attempt++) {
      try {
        await logEventsFn([
          {
            root: sessionRoot,
            action: "compromise",
            correctNumber,
            payload: {
              compromised: nowIso,
              terminated: nowIso,
            },
          },
        ]);
        break;
      } catch (error) {
        if (error.statusCode != 412 || attempt == tries) throw error;
        const reread = await aggregateFn(sessionRoot, { notFoundThrows: false });
        // Already ended by the other writer, so there is nothing to write.
        if (!reread || reread.state.compromised || reread.state.terminated)
          break;
        correctNumber = reread.lastEventNumber + 1;
      }
    }
    throw deps.invalidCredentialsError.message("This session has been compromised.");
  }

  if (!equalHash(presentedHash, state.refreshHash))
    throw deps.invalidCredentialsError.message("This refresh token isn't valid.");

  const expiresMs = Date.parse(state.refreshExpires);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now())
    throw deps.invalidCredentialsError.message("This refresh token has expired.");

  // Sessions started from another network's node key re-verify that key on
  // every refresh so key revocation stops session renewal immediately.
  const sessionNetwork = state.network || process.env.NETWORK;
  const inherits = sessionNetwork != process.env.NETWORK;
  if (inherits || state.origin) {
    const read = await readFactFn({
      name: "valid",
      domain: "key",
      service: "system",
      context: { origin: state.origin },
    });
    if (read?.body?.valid !== true)
      throw deps.invalidCredentialsError.message("This key isn't valid.");
  }

  // If the session belongs to an account, verify its credentialVersion has not
  // been superseded by a password or 2FA change in another session.
  let accountCredentialVersion;
  if (state.account?.root) {
    const accountAggregate = await aggregateFn(state.account.root, {
      domain: "account",
      service: state.account.service,
      network: state.account.network,
      notFoundThrows: false,
    });
    const currentVersion = accountAggregate?.state?.credentialVersion ?? 0;
    const sessionVersion = state.credentialVersion ?? 0;
    if (
      sessionVersion < currentVersion &&
      sessionRoot !== accountAggregate?.state?.credentialVersionSession
    )
      throw deps.invalidCredentialsError.message(
        "This session is no longer active.",
      );
    accountCredentialVersion = currentVersion;
  }

  // Reconstruct full session context from stored state (and scene if active).
  const nextContext = {
    network: sessionNetwork,
    session: {
      root: sessionRoot,
      service: process.env.SERVICE,
      network: process.env.NETWORK,
    },
    ...(state.device && { device: state.device }),
    ...(state.origin && { origin: state.origin }),
    ...(state.principal && { principal: state.principal }),
    ...(state.account && { account: state.account }),
  };

  if (state.scene?.root) {
    const sceneAggregate = await aggregateFn(state.scene.root, {
      domain: "scene",
      notFoundThrows: false,
    });
    if (
      sceneAggregate?.state &&
      sceneAggregate.state.deleted == undefined &&
      sceneAggregate.state.group &&
      sceneAggregate.state.subject
    ) {
      const { group, subject } = sceneAggregate.state;
      nextContext.scene = state.scene;
      nextContext.group = {
        root: group.root,
        service: group.service,
        network: group.network,
      };
      nextContext.domain = subject.domain;
      nextContext[subject.domain] = {
        root: subject.root,
        service: subject.service,
        network: subject.network,
      };
    }
  }

  // Rotate single-use opaque refresh token.
  const nextSecret = deps.randomBytes(32).toString("base64url");
  const nextRefreshToken = `s_${sessionRoot}_${nextSecret}`;
  const nextRefreshHash = sha256(nextRefreshToken);
  const nextRefreshExpires = new Date(Date.now() + REFRESH_TTL_MS).toISOString();
  const nextGeneration = (state.refreshGeneration || 0) + 1;
  const nextPrevious = [...previous, state.refreshHash].slice(-MAX_PREVIOUS_HASHES);

  // Mint fresh 15-minute ML-DSA-65 Bearer access token.
  const accessToken = await deps.createJwt({
    options: {
      issuer: `https://${`f.${process.env.NETWORK}`}`,
      ...(state.principal?.root && { subject: state.principal.root }),
      audience: [
        process.env.NETWORK,
        ...(inherits ? [sessionNetwork] : []),
      ],
      expiresIn: ACCESS_TTL_MS,
    },
    payload: {
      context: nextContext,
    },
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
        root: sessionRoot,
        action: "rotate-refresh",
        correctNumber: lastEventNumber + 1,
        payload: {
          refreshHash: nextRefreshHash,
          refreshExpires: nextRefreshExpires,
          refreshGeneration: nextGeneration,
          previousRefreshHashes: nextPrevious,
          ...(accountCredentialVersion !== undefined && {
            credentialVersion: accountCredentialVersion,
          }),
        },
      },
    ],
    response: {
      context: nextContext,
      accessToken,
      expiresIn: ACCESS_TTL_SECONDS,
      tokenType: "Bearer",
      ...(tokenSource !== "cookie" && { refreshToken: nextRefreshToken }),
    },
    tokens: [
      {
        network: sessionNetwork,
        type: "refresh",
        value: nextRefreshToken,
        expires: nextRefreshExpires,
        sameSite: "strict",
      },
    ],
  };
};
