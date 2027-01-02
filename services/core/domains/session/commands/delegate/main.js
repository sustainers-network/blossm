import { SECONDS_IN_MINUTE } from "@blossm/duration-consts";

import deps from "./deps.js";

const DEFAULT_TTL_SECONDS = 5 * SECONDS_IN_MINUTE;
const MAX_TTL_SECONDS = 15 * SECONDS_IN_MINUTE;
const MAX_ACT_DEPTH = 4;
const MAX_AGENT_LENGTH = 256;

const same = (a, b) =>
  a?.root == b?.root && a?.service == b?.service && a?.network == b?.network;

const actDepth = (act) => {
  let depth = 0;
  let current = act;
  while (current && typeof current == "object") {
    depth++;
    current = current.act;
  }
  return depth;
};

const scopeCoveredBy = (requested, granted) =>
  granted.some((pattern) => {
    if (pattern === "*" || pattern === requested) return true;
    if (pattern.endsWith(":*")) {
      const prefix = pattern.slice(0, -1);
      return requested.startsWith(prefix);
    }
    return false;
  });

const expirySeconds = (exp) => {
  if (typeof exp == "number" && Number.isFinite(exp)) return Math.floor(exp);
  if (typeof exp == "string" && Number.isFinite(Date.parse(exp)))
    return Math.floor(Date.parse(exp) / 1000);
  return undefined;
};

// Mints a short-lived, attenuated RFC 8693 delegated agent access token
// carrying `act` (actor chain), `scopes`, and optional `allowedRoots` and
// `maxCost`. Never sets a cookie and never expands caller authority.
export default async ({ payload, context, claims = {}, aggregateFn }) => {
  const agent = typeof payload?.agent == "string" ? payload.agent.trim() : "";
  if (!agent || agent.length > MAX_AGENT_LENGTH)
    throw deps.badRequestError.message(
      "Agent must be a non-empty string up to 256 characters.",
    );

  const scopes = Array.isArray(payload?.scopes)
    ? [...new Set(payload.scopes.map((s) => String(s).trim()).filter(Boolean))]
    : [];
  if (!scopes.length)
    throw deps.badRequestError.message("At least one scope is required.");

  if (
    payload.maxCost !== undefined &&
    (typeof payload.maxCost != "number" ||
      !Number.isFinite(payload.maxCost) ||
      payload.maxCost < 0)
  )
    throw deps.badRequestError.message("maxCost must be a non-negative number.");

  if (
    payload.expiresIn !== undefined &&
    (typeof payload.expiresIn != "number" ||
      !Number.isFinite(payload.expiresIn) ||
      payload.expiresIn <= 0)
  )
    throw deps.badRequestError.message("expiresIn must be a positive number.");

  const { state } = await aggregateFn(context.session.root);
  if (state.terminated || state.compromised)
    throw deps.badRequestError.message("This session is terminated.");

  // Reject sibling sessions revoked by a password or 2FA change on the account.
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
      context.session.root !== accountAggregate?.state?.credentialVersionSession
    )
      throw deps.badRequestError.message("This session is terminated.");
  }

  if (!["principal", "account"].every((key) => same(context[key], state[key])))
    throw deps.forbiddenError.message("This context isn't the session's.");

  // Never mint node/connection-bearing tokens through session.delegate, and
  // keep any scene claim aligned with the session's stored scene.
  if (context.key != undefined || context.connection != undefined)
    throw deps.forbiddenError.message("This context isn't the session's.");
  if (context.scene != undefined && !same(context.scene, state.scene))
    throw deps.forbiddenError.message("This context isn't the session's.");

  if (actDepth(claims.act) >= MAX_ACT_DEPTH)
    throw deps.forbiddenError.message("Delegation depth limit reached.");

  // Attenuation: a delegated caller can only narrow scopes, roots, and cost.
  if (Array.isArray(claims.scopes)) {
    const allowed = scopes.every((scope) =>
      scopeCoveredBy(scope, claims.scopes),
    );
    if (!allowed)
      throw deps.forbiddenError.message(
        "Requested scopes exceed caller's scopes.",
      );
  }

  let effectiveAllowedRoots;
  if (Array.isArray(claims.allowedRoots)) {
    if (payload.allowedRoots === undefined) {
      effectiveAllowedRoots = [...claims.allowedRoots];
    } else {
      const parentSet = new Set(claims.allowedRoots);
      if (!payload.allowedRoots.every((r) => parentSet.has(r)))
        throw deps.forbiddenError.message(
          "Requested roots exceed caller's allowed roots.",
        );
      effectiveAllowedRoots = [...new Set(payload.allowedRoots)];
    }
  } else if (Array.isArray(payload.allowedRoots)) {
    effectiveAllowedRoots = [...new Set(payload.allowedRoots)];
  }

  let effectiveMaxCost;
  if (claims.maxCost !== undefined) {
    if (payload.maxCost !== undefined && payload.maxCost > claims.maxCost)
      throw deps.forbiddenError.message(
        "Requested maxCost exceeds caller's limit.",
      );
    effectiveMaxCost =
      payload.maxCost !== undefined ? payload.maxCost : claims.maxCost;
  } else if (payload.maxCost !== undefined) {
    effectiveMaxCost = payload.maxCost;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const requestedTtl = Math.min(
    Math.floor(payload.expiresIn ?? DEFAULT_TTL_SECONDS),
    MAX_TTL_SECONDS,
  );
  const parentExp = expirySeconds(claims.exp);
  const remaining =
    parentExp !== undefined ? Math.max(0, parentExp - nowSec) : requestedTtl;
  const ttlSeconds = Math.min(requestedTtl, remaining);
  if (ttlSeconds <= 0)
    throw deps.badRequestError.message("Caller token has expired.");

  const act = {
    sub: agent,
    ...(claims.act && { act: claims.act }),
  };

  const accessToken = await deps.createJwt({
    options: {
      issuer: `https://${`f.${process.env.NETWORK}`}`,
      subject: claims.sub || context.principal.root,
      audience: claims.aud || [process.env.NETWORK],
      // Fixed before signing so signing latency cannot extend the expiry.
      expiresAt: nowSec + ttlSeconds,
    },
    payload: {
      context,
      act,
      scopes,
      ...(effectiveAllowedRoots !== undefined && {
        allowedRoots: effectiveAllowedRoots,
      }),
      ...(effectiveMaxCost !== undefined && { maxCost: effectiveMaxCost }),
    },
    ...(await deps.signer({
      ring: "jwt",
      key: "access",
      location: "global",
      project: process.env.GCP_PROJECT,
    })),
  });

  return {
    response: {
      accessToken,
      expiresIn: ttlSeconds,
      tokenType: "Bearer",
      act,
      scopes,
      ...(effectiveAllowedRoots !== undefined && {
        allowedRoots: effectiveAllowedRoots,
      }),
      ...(effectiveMaxCost !== undefined && { maxCost: effectiveMaxCost }),
    },
  };
};
