import deps from "./deps.js";

// Two references name the same thing, or neither is there.
const same = (a, b) =>
  a?.root == b?.root && a?.service == b?.service && a?.network == b?.network;

// Signs an access token for the context it is sent, and writes nothing. The
// caller has already written what the context says.
export default async ({ context, claims, aggregateFn }) => {
  // Get the aggregate for this session.
  const { state } = await aggregateFn(context.session.root);

  // Make sure the session isn't terminated.
  if (state.terminated)
    throw deps.badRequestError.message("This session is terminated.");

  // Sign only for the principal and account the session holds.
  if (!["principal", "account"].every((key) => same(context[key], state[key])))
    throw deps.forbiddenError.message("This context isn't the session's.");

  // Never mint node/connection-bearing tokens through session.access, and keep
  // any scene claim aligned with the session's stored scene.
  if (context.key != undefined || context.connection != undefined)
    throw deps.forbiddenError.message("This context isn't the session's.");
  if (context.scene != undefined && !same(context.scene, state.scene))
    throw deps.forbiddenError.message("This context isn't the session's.");

  const token = await deps.createJwt({
    options: {
      issuer: claims.iss,
      // The current subject, or the session's principal when there is none.
      subject: claims.sub || context.principal?.root,
      audience: claims.aud,
      // The old token's own expiry, so this one can't outlive it.
      expiresAt: claims.exp,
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
    },
    tokens: [
      {
        // The token should be used by the context's network, or the network of this service.
        network: context.network || process.env.NETWORK,
        type: "access",
        value: token,
      },
    ],
  };
};
