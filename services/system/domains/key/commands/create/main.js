import deps from "./deps.js";

export default async ({ payload, context, aggregateFn }) => {
  const node = context.domain == "node" && context.node;

  if (!node)
    throw deps.forbiddenError.message("A key can only be made by a node.");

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
  // has to have proven that network first. See the node verify command.
  if (!nodeAggregate.state.verified)
    throw deps.forbiddenError.message(
      "This node's network hasn't been verified."
    );

  const keyRoot = deps.uuid();
  const principalRoot = deps.uuid();

  return {
    events: [
      {
        domain: "principal",
        service: "core",
        action: "add-roles",
        payload: {
          roles: [
            ...payload.roles.map((role) => ({
              id: role,
              subject: {
                root: context.node.root,
                domain: "node",
                service: context.node.service,
                network: context.node.network,
              },
            })),
            // A key is a member of the scene's group, like anyone who acts
            // in the scene. Its tokens name the scene, and a scene's token
            // only works for a principal with a role in the scene's group.
            {
              id: "GroupMember",
              subject: {
                root: context.group.root,
                domain: "group",
                service: context.group.service,
                network: context.group.network,
              },
            },
          ],
        },
        root: principalRoot,
      },
      {
        domain: "principal",
        service: "core",
        action: "set-subject",
        payload: {
          subject: {
            domain: "key",
            root: keyRoot,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
        },
        // The key's own principal. Without a root the event would start a new one.
        root: principalRoot,
      },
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
        },
        root: keyRoot,
      },
    ],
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
  };
};
