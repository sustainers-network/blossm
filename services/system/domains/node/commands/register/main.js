import deps from "./deps.js";

const rule = "register.node.system";

// One registration has one node. The node's root is worked out from the
// session that asks and the idempotency value it sends, so asking again with
// the same value lands on the same root, and no other session can. Neither
// can be read back from the root. Shaped as a version 4 UUID, which is what a
// root is checked to be.
const rootFor = ({ session, idempotency }) => {
  const hash = deps
    .createHash("sha256")
    .update(JSON.stringify(["node.register", session.root, idempotency]))
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

// Run because a node's `register` event was saved: by the request that saved
// it, before it answers, and by that event's notice until the work is stored
// as done. `operation.source` is the stored event and `operation.id` its hash.
// Everything written is taken from that event, so a second run writes the
// same. No token is signed here: a notice has nobody to hand one to.
const finish = async ({ operation: { id, source }, commandFn }) => {
  const node = {
    root: source.headers.root,
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };

  // Register the scene. Whoever registers it becomes an admin of its group,
  // which is what lets them verify the node and manage its keys. A scene's
  // root is worked out from its subject, so a second run is answered with the
  // scene the first one wrote. `principal` is the one made for a session that
  // had none.
  const {
    body: {
      receipt: { scene, group, principal },
    },
  } = await commandFn({
    name: "register",
    domain: "scene",
    service: "core",
    payload: { subject: { ...node, domain: process.env.DOMAIN } },
    options: { completeOnly: true },
    step: "scene-register",
  });

  return {
    events: [
      {
        action: "complete",
        root: node.root,
        correctNumber: source.headers.number + 1,
        // References only.
        payload: {
          source: id,
          node,
          scene,
          group,
          ...(principal && { principal }),
        },
      },
    ],
  };
};

export default async ({
  operation,
  idempotency,
  payload,
  context,
  commandFn,
  aggregateFn,
  logEventsFn,
}) => {
  if (operation) return finish({ operation, commandFn });

  // Without a value that a second try repeats, a caller that never got its
  // answer could only register another node.
  if (!idempotency)
    throw deps.badRequestError.message("An idempotency value is required.", {
      info: { reason: "idempotency-required" },
    });

  const nodeRoot = rootFor({ session: context.session, idempotency });

  // What a registered node is answered with, the first time and every time it
  // is asked for again. It runs once the work above is stored as done, whoever
  // did it, and `completion` is that stored `complete` event.
  const thenFn = async ({ completion }) => {
    const { node, scene, group, principal } = completion.payload;
    const receipt = { node, scene, group };

    // The session had a principal when it registered, and keeps it.
    if (!principal) return { response: { receipt } };

    // Sign a token for the session as it is now stored. Nothing is written,
    // so asking again signs another for the same session and expiry.
    const {
      body: {
        _tokens,
        context: newContext,
        accessToken,
        expiresIn,
        tokenType,
      },
    } = await commandFn({
      domain: "session",
      name: "access",
      service: "core",
      context: { ...context, principal },
    });

    return {
      response: {
        receipt: { ...receipt, principal },
        context: newContext,
        ...(accessToken && { accessToken, expiresIn, tokenType }),
      },
      ...(_tokens && { tokens: _tokens }),
    };
  };

  // What is answered once the node's `register` is stored, whoever stored it:
  // the work above is finished for that event if it was not, and `thenFn`
  // answers from its completion.
  const registered = {
    afterCommit: { rule, event: { root: nodeRoot, number: 0 } },
    statusCode: 202,
    thenFn,
  };

  // Registering again with the same value is answered with the node that is
  // there, unless it asks for another network.
  const pickUp = ({ state }) => {
    if (state.network != payload.network)
      throw deps.conflictError.message(
        "This idempotency value registered another network."
      );
    return registered;
  };

  const existing = await aggregateFn(nodeRoot, { notFoundThrows: false });
  if (existing) return pickUp(existing);

  try {
    // The node, written before anything else. Written here and not handed
    // back to be written, so that a refused number can be answered below.
    await logEventsFn([
      {
        action: "register",
        root: nodeRoot,
        payload: { network: payload.network },
        correctNumber: 0,
      },
    ]);
  } catch (error) {
    if (error.statusCode != 412) throw error;
    // The same session sent the same value twice at one moment, and the
    // other request wrote the node between the read above and this write.
    // This one is answered as it would be had it asked a moment later.
    const winner = await aggregateFn(nodeRoot, { notFoundThrows: false });
    if (!winner) throw error;
    return pickUp(winner);
  }

  return registered;
};
