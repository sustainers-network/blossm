import deps from "./deps.js";

const rule = "create.key.system";

// Run because a key's `create` event was saved: by the request that saved it,
// before it answers, and by that event's notice until the work is stored as
// done. `operation.source` is the stored event and `operation.id` its hash.
// Everything written is taken from that event, so a second run writes the
// same. The secret is not in the event, so nothing here can know or answer it.
const setUp = async ({
  operation: { id, source },
  context,
  commandFn,
  logEventsFn,
}) => {
  const { principal, roles } = source.payload;
  const key = {
    root: source.headers.root,
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };

  // The key's own principal: its roles over the node and what it is the
  // principal of, both written together.
  await logEventsFn(
    [
      {
        domain: "principal",
        service: "core",
        action: "add-roles",
        payload: {
          roles: [
            ...roles.map((role) => ({
              id: role,
              subject: {
                root: context.node.root,
                domain: "node",
                service: context.node.service,
                network: context.node.network,
              },
            })),
          ],
        },
        root: principal.root,
      },
      {
        domain: "principal",
        service: "core",
        action: "set-subject",
        payload: { subject: { domain: "key", ...key } },
        // The key's own principal. Without a root the event would start a new one.
        root: principal.root,
      },
    ],
    { step: "principal-setup" }
  );

  // A key is a member of the scene's group, like anyone who acts in the
  // scene. Its tokens name the scene, and a scene's token only works for a
  // principal with a role in the scene's group. `group.change-principals`
  // owns who is in a group and writes it. A second run finds the key a
  // member and writes nothing.
  await commandFn({
    domain: "group",
    service: context.group.service,
    name: "change-principals",
    root: context.group.root,
    options: {
      operation: "set",
      principals: [{ ...principal, roles: ["GroupMember"] }],
    },
    step: "group-member",
  });

  return {
    events: [
      {
        action: "complete",
        root: key.root,
        correctNumber: source.headers.number + 1,
        // References only.
        payload: { source: id, key, principal },
      },
    ],
  };
};

export default async ({
  operation,
  payload,
  context,
  aggregateFn,
  commandFn,
  logEventsFn,
}) => {
  if (operation) return setUp({ operation, context, commandFn, logEventsFn });

  const node = context.domain == "node" && context.node;

  if (!node)
    throw deps.forbiddenError.message("A key can only be made by a node.");

  // Held in this request's memory only. Its hash is what gets written.
  const secret = deps.randomStringOfLength(40);

  const [hash, nodeAggregate] = await Promise.all([
    deps.hash(secret),
    aggregateFn(node.root, {
      domain: "node",
      service: node.service,
      network: node.network,
    }),
  ]);

  // A key carries the node's network into every token it earns, so the node
  // has to have proven that network first and must not be suspended.
  if (!nodeAggregate.state.verified)
    throw deps.forbiddenError.message(
      "This node's network hasn't been verified."
    );
  if (nodeAggregate.state.suspended)
    throw deps.forbiddenError.message(
      "This node's network verification is suspended."
    );

  const keyRoot = deps.uuid();
  const principalRoot = deps.uuid();

  return {
    events: [
      // The key, written before anything else and before the answer. It names
      // the principal and the roles that `setUp` above gives it.
      {
        action: "create",
        payload: {
          name: payload.name,
          network: nodeAggregate.state.network,
          scene: context.scene,
          domain: {
            ...context[context.domain],
            name: context.domain,
          },
          principal: {
            root: principalRoot,
            service: "core",
            network: process.env.NETWORK,
          },
          secret: hash,
          roles: payload.roles,
        },
        root: keyRoot,
        correctNumber: 0,
      },
    ],
    // The principal's setup runs for the stored event before the answer.
    afterCommit: { rule, event: 0 },
    // Only then is the secret answered, this once. It is in no event, so a
    // request that stops before here leaves a key nobody can use: its setup is
    // still finished by the event's notice, and the caller makes another key.
    thenFn: () => ({
      response: {
        root: keyRoot,
        secret,
        receipt: {
          key: {
            root: keyRoot,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
        },
      },
    }),
  };
};
