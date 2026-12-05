import deps from "./deps.js";

const perRequest = 20;

// Lets other networks in. On a network it lets in, the group's roles count
// at that network's gateways, sessions that came through it can manage the
// group's members, and its nodes can list them.
export default async ({ context, payload, root, aggregateFn }) => {
  if (payload.networks.some((network) => deps.domain(network)))
    throw deps.badRequestError.message("Each network has to be a domain.");

  if (payload.networks.length > perRequest)
    throw deps.badRequestError.message(
      `At most ${perRequest} networks can be added at a time.`
    );

  const group = await aggregateFn(root);

  // Only an admin, in a session that came through a network the group
  // already lets in. Read from the group's own list, like its other commands.
  if (
    !(group.state.networks || []).includes(context.network) ||
    !(group.state.admins || []).includes(context.principal.root)
  )
    throw deps.forbiddenError.message("This group isn't accessible.");

  const networks = [...new Set(payload.networks)].filter(
    (network) => !group.state.networks.includes(network)
  );
  if (!networks.length) return;

  return {
    events: [
      {
        action: "add-networks",
        root,
        // Numbered, so a change made from a group that has since changed is
        // refused.
        correctNumber: group.lastEventNumber + 1,
        payload: { networks },
      },
    ],
  };
};
