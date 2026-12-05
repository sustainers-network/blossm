import deps from "./deps.js";

const perRequest = 20;

// Shuts networks out again. See add-networks for what a network that is let
// in can do.
export default async ({ context, payload, root, aggregateFn }) => {
  if (payload.networks.length > perRequest)
    throw deps.badRequestError.message(
      `At most ${perRequest} networks can be removed at a time.`
    );

  const group = await aggregateFn(root);

  // Only an admin, in a session that came through a network the group
  // already lets in. Read from the group's own list, like its other commands.
  if (
    !(group.state.networks || []).includes(context.network) ||
    !(group.state.admins || []).includes(context.principal.root)
  )
    throw deps.forbiddenError.message("This group isn't accessible.");

  // The network the admin is acting through stays, so a group can always
  // still be managed from somewhere.
  if (payload.networks.includes(context.network))
    throw deps.badRequestError.message(
      "The network you're acting through can't be removed."
    );

  const networks = [...new Set(payload.networks)].filter((network) =>
    group.state.networks.includes(network)
  );
  if (!networks.length) return;

  return {
    events: [
      {
        action: "remove-networks",
        root,
        correctNumber: group.lastEventNumber + 1,
        payload: { networks },
      },
    ],
  };
};
