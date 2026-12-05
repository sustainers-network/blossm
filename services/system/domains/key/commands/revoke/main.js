import deps from "./deps.js";

export default async ({ root, context, aggregateFn }) => {
  const node = context.node;

  const keyAggregate = await aggregateFn(root);

  // Make sure the key belongs to the node the session is in.
  if (keyAggregate.state.domain.root != node.root)
    throw deps.forbiddenError.message("A key can only be revoked by its node.");

  // Take away what a key holds: its role over the node, so a connection
  // token it already opened stops passing the gateways' permission checks,
  // and its place in the scene's group.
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
        // Both rungs: an admin may have promoted the key.
        ...["GroupMember", "GroupAdmin"].map((id) => ({
          id,
          subject: {
            root: context.group.root,
            domain: "group",
            service: context.group.service,
            network: context.group.network,
          },
        })),
      ],
    },
  };

  // An admin may have promoted the key, so it comes off the group's list of
  // admins as well. Not numbered: a revocation must not wait on the group.
  const removeAdmin = {
    domain: "group",
    service: context.group.service,
    network: context.group.network,
    action: "remove-admins",
    root: context.group.root,
    payload: { admins: [keyAggregate.state.principal.root] },
  };

  // Already revoked. The role removal is sent again all the same: it is
  // queued after the revocation is written, so an earlier attempt can have
  // revoked the key and failed before the removal was queued. Removing a role
  // that is already gone changes nothing.
  if (keyAggregate.state.revoked) return { events: [removeRole, removeAdmin] };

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
      removeAdmin,
    ],
  };
};
