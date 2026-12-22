import deps from "./deps.js";

// Two references name the same thing, or neither is there.
const same = (a, b) =>
  a?.root == b?.root && a?.service == b?.service && a?.network == b?.network;

// Token context keys that belong to the session itself and can never be
// overwritten or deleted as a scene subject domain.
const RESERVED_KEYS = new Set([
  "session",
  "principal",
  "account",
  "network",
  "scene",
  "group",
  "domain",
  "key",
  "connection",
]);

export default async ({ payload, context, claims, aggregateFn }) => {
  // Get aggregates for the principal, this session, and the context to be switched in to.
  const [sessionAggregate, sceneAggregate, principalAggregate] =
    await Promise.all([
      aggregateFn(context.session.root),
      aggregateFn(payload.scene, {
        domain: "scene",
      }),
      aggregateFn(context.principal.root, {
        domain: "principal",
        notFoundThrows: false,
      }),
    ]);

  // Make sure the session hasn't already been terminated.
  if (sessionAggregate.state.terminated)
    throw deps.badRequestError.message("This session is terminated.");

  // Sign only for the principal and account the session actually holds.
  if (
    !["principal", "account"].every((key) =>
      same(context[key], sessionAggregate.state[key])
    )
  )
    throw deps.forbiddenError.message("This context isn't the session's.");

  // Make sure the principal has access to the scene being changed to: a role
  // in its group.
  const group = sceneAggregate.state.group;
  if (
    !((principalAggregate && principalAggregate.state.roles) || []).some(
      (role) =>
        role.subject.domain == "group" &&
        role.subject.root == group.root &&
        role.subject.service == group.service &&
        role.subject.network == group.network
    )
  )
    throw deps.forbiddenError.message("This scene isn't accessible.", {
      info: { scene: payload.scene },
    });

  // Make sure the scene hasn't been deleted.
  if (sceneAggregate.state.deleted != undefined)
    throw deps.badRequestError.message("This scene has been deleted.");

  // Copy the context and remove the old scene's subject without mutating the
  // incoming context or touching reserved session keys.
  const nextContext = { ...context };
  if (context.domain && !RESERVED_KEYS.has(context.domain))
    delete nextContext[context.domain];

  // The scene's subject goes into the token under its domain name, and a
  // gateway reads it from there to tell what the scene is of. A name the
  // token already uses would leave something else in that place.
  const taken = sceneAggregate.state.subject.domain;
  if (taken in nextContext || RESERVED_KEYS.has(taken))
    throw deps.badRequestError.message(
      "This scene can't be entered: its subject's name is used by the token."
    );

  // Create a new token inheriting from the current session.
  const token = await deps.createJwt({
    options: {
      issuer: claims.iss,
      subject: claims.sub,
      audience: claims.aud,
      // The old token's own expiry, so this one can't outlive it.
      expiresAt: claims.exp,
    },
    payload: {
      context: {
        // Add the routing information of the new scene: what the scene is
        // of. Nothing below has its name, see above.
        [sceneAggregate.state.subject.domain]: {
          root: sceneAggregate.state.subject.root,
          service: sceneAggregate.state.subject.service,
          network: sceneAggregate.state.subject.network,
        },
        // Inherit the current session's context.
        ...nextContext,
        // Add the scene.
        scene: {
          root: payload.scene,
          service: process.env.SERVICE,
          network: process.env.NETWORK,
        },
        // Add the scene's group. Gateways weigh the caller's roles in it:
        // what someone may do in a scene is what their group role allows.
        group: {
          root: group.root,
          service: group.service,
          network: group.network,
        },
        // Add the domain of the new scene.
        domain: sceneAggregate.state.subject.domain,
      },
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
      // Change the session's scene.
      {
        action: "change-scene",
        root: context.session.root,
        // Numbered, like every session event, so the session's count is
        // never behind when the next command numbers its own.
        correctNumber: sessionAggregate.lastEventNumber + 1,
        payload: {
          scene: {
            root: payload.scene,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
        },
      },
    ],
    tokens: [
      {
        // The token can access the network specified in the context, or this service's network.
        network: context.network || process.env.NETWORK,
        type: "access",
        value: token,
      },
    ],
  };
};
