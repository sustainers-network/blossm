import deps from "./deps.js";

export default async ({ root, context, aggregateFn, commandFn }) => {
  const node = context.node;

  const keyAggregate = await aggregateFn(root);

  // Make sure the key belongs to the node the session is in.
  if (keyAggregate.state.domain.root != node.root)
    throw deps.forbiddenError.message("A key can only be revoked by its node.");

  // Take away the key's role over the node, so a connection token it
  // already opened stops passing the gateways' permission checks.
  const removeRole = {
    domain: "principal",
    service: "core",
    action: "remove-roles",
    root: keyAggregate.state.principal.root,
    payload: {
      roles: [
        {
          id: "NodeNetwork",
          subject: {
            root: node.root,
            domain: "node",
            service: node.service,
            network: node.network,
          },
        },
      ],
    },
  };

  // And its place in the scene's group, once the revocation is written:
  // everything it holds there, an admin's place too if it was promoted.
  // `group.change-principals` owns who is in a group and writes it. When it
  // fails the request does, with the key revoked, and revoking again runs
  // this again. For a key that holds nothing in the group it writes nothing.
  const thenFn = async () => {
    await commandFn({
      domain: "group",
      service: context.group.service,
      name: "change-principals",
      root: context.group.root,
      options: {
        operation: "set",
        principals: [{ ...keyAggregate.state.principal, roles: [] }],
      },
    });
  };

  // Already revoked. What the key held is taken away all the same: an
  // earlier attempt can have revoked the key and failed before that was
  // done. Removing a role that is already gone changes nothing.
  if (keyAggregate.state.revoked) return { events: [removeRole], thenFn };

  return {
    events: [
      // Revoke the key. Numbered, so it is written before the command answers.
      {
        action: "revoke",
        root,
        correctNumber: keyAggregate.lastEventNumber + 1,
        payload: { revoked: deps.stringDate() },
      },
      removeRole,
    ],
    thenFn,
  };
};
