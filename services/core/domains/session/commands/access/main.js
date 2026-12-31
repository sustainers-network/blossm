import deps from "./deps.js";

const ACCESS_TTL_SECONDS = 15 * 60;

// Two references name the same thing, or neither is there.
const same = (a, b) =>
  a?.root == b?.root && a?.service == b?.service && a?.network == b?.network;

const expirySeconds = (exp) => {
  if (typeof exp == "number" && Number.isFinite(exp)) return Math.floor(exp);
  if (typeof exp == "string" && Number.isFinite(Date.parse(exp)))
    return Math.floor(Date.parse(exp) / 1000);
  return undefined;
};

// Signs a short-lived ML-DSA-65 Bearer access token for the context it is sent,
// and writes nothing. The caller has already written what the context says.
export default async ({ context, claims = {}, aggregateFn }) => {
  // Get the aggregate for this session.
  const { state } = await aggregateFn(context.session.root);

  // Make sure the session isn't terminated or compromised.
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

  // Sign only for the principal and account the session holds.
  if (!["principal", "account"].every((key) => same(context[key], state[key])))
    throw deps.forbiddenError.message("This context isn't the session's.");

  // Never mint node/connection-bearing tokens through session.access, and keep
  // any scene claim aligned with the session's stored scene.
  if (context.key != undefined || context.connection != undefined)
    throw deps.forbiddenError.message("This context isn't the session's.");
  if (context.scene != undefined && !same(context.scene, state.scene))
    throw deps.forbiddenError.message("This context isn't the session's.");

  // Cap expiry to 15 minutes from now and never later than the caller's token.
  const nowSec = Math.floor(Date.now() / 1000);
  const callerExp = expirySeconds(claims.exp);
  const expSec =
    callerExp !== undefined
      ? Math.min(callerExp, nowSec + ACCESS_TTL_SECONDS)
      : nowSec + ACCESS_TTL_SECONDS;

  const token = await deps.createJwt({
    options: {
      issuer: `https://${`f.${process.env.NETWORK}`}`,
      // The current subject, or the session's principal when there is none.
      subject: claims.sub || context.principal?.root,
      audience: claims.aud || [process.env.NETWORK],
      // Fixed before signing so signing latency cannot extend the expiry.
      expiresAt: expSec,
    },
    payload: {
      context,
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
    response: {
      context,
      accessToken: token,
      expiresIn: Math.max(0, expSec - nowSec),
      tokenType: "Bearer",
    },
  };
};
