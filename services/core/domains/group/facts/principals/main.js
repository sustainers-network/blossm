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
  await aggregateFn(root);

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
      roles: (principal.state.roles || [])
        .filter(
          (role) =>
            role.subject.root == root &&
            role.subject.domain == "group" &&
            role.subject.service == process.env.SERVICE &&
            role.subject.network == process.env.NETWORK
        )
        .map((role) => role.id),
    }))
    // The query matches the root alone: a role over something else that
    // shares it is not a role in this group.
    .filter((principal) => principal.roles.length);

  // Only a member sees who else is in the group. Projections also read this
  // to find whom to push a view's updates to: one inside this network calls
  // with no context at all, and another network's calls with its node's key.
  // The gateway route must stay protected, so that no context means internal.
  const caller = (context && context.principal) || {};
  if (
    context &&
    !context.key &&
    (!caller.root ||
      !principals.some(
        (p) =>
          p.root == caller.root &&
          p.service == caller.service &&
          p.network == caller.network
      ))
  )
    throw forbidden.message("This group isn't accessible.");

  if (!streamFn) return { response: principals.slice(0, 100) };
  for (const principal of principals) streamFn(principal);
};
