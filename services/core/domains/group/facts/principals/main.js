import { forbidden } from "@blossm/errors";

// A group's members are the principals holding a role in it. They are not
// kept together anywhere, so a group has no size limit.
export default async ({
  root,
  context,
  aggregateFn,
  queryAggregatesFn,
  streamFn,
}) => {
  // A group that doesn't exist isn't found.
  const group = await aggregateFn(root);

  const inGroup = (role) =>
    role.subject.root == root &&
    role.subject.domain == "group" &&
    role.subject.service == process.env.SERVICE &&
    role.subject.network == process.env.NETWORK;

  // Only a member sees who else is in the group. Projections also read this
  // to find whom to push a view's updates to: one inside this network calls
  // with no context at all, and another network's calls with its node's key.
  // The gateway route must stay protected, so that no context means internal.
  // A key is answered only for a group that lets its network in: the
  // network is the one its node proved, written into the key's token.
  if (
    context &&
    context.key &&
    !(group.state.networks || []).includes(context.network)
  )
    throw forbidden.message("This group isn't accessible.");

  // Asked of the caller's own principal, before the group is searched.
  if (context && !context.key) {
    const caller =
      context.principal &&
      context.principal.root &&
      (await aggregateFn(context.principal.root, {
        domain: "principal",
        notFoundThrows: false,
      }));
    if (!((caller && caller.state.roles) || []).some(inGroup))
      throw forbidden.message("This group isn't accessible.");
  }

  // ponytail: the whole search is held in memory before it is answered or
  // streamed. Page it in the store if groups grow past a few thousand.
  const principals = (
    await queryAggregatesFn({
      domain: "principal",
      queryPairs: [{ key: "roles.subject.root", value: root }],
    })
  )
    .map((principal) => ({
      root: principal.root,
      service: principal.service,
      network: principal.network,
      roles: (principal.state.roles || []).filter(inGroup).map((role) => role.id),
    }))
    // The query matches the root alone: a role over something else that
    // shares it is not a role in this group.
    .filter((principal) => principal.roles.length);

  if (!streamFn) return { response: principals.slice(0, 100) };
  for (const principal of principals) streamFn(principal);
};
