import deps from "./deps.js";

// A principal's roles are read by its root alone, so the root alone says
// whether two are the same: naming oneself with another service or network
// is still naming oneself.
const same = (a, b) => a.root == b.root;

// The roles a principal holds in this group. A group's members and their
// roles live only on each principal.
const heldIn = async ({ principal, root, aggregateFn }) => {
  const principalAggregate = await aggregateFn(principal.root, {
    domain: "principal",
    notFoundThrows: false,
  });
  return ((principalAggregate && principalAggregate.state.roles) || []).filter(
    (role) =>
      role.subject.root == root &&
      role.subject.domain == "group" &&
      role.subject.service == process.env.SERVICE &&
      role.subject.network == process.env.NETWORK
  );
};

export default async ({ context, payload, root, aggregateFn }) => {
  const groupAggregate = await aggregateFn(root);

  // Only allow removing from a group that the caller's network can reach.
  if (!(groupAggregate.state.networks || []).includes(context.network))
    throw deps.forbiddenError.message("This group isn't accessible.");

  // Who runs the group is read from the group, not from the caller's roles:
  // the group's list changes in order, so an admin who has just been put out
  // or stepped down is refused at once. The caller stays on the list (see
  // below), so the group is never left without an admin.
  const admins = groupAggregate.state.admins || [];
  const isAdmin = admins.includes(context.principal.root);

  // Make sure the caller is in the group.
  if (
    !isAdmin &&
    !(await heldIn({ principal: context.principal, root, aggregateFn })).length
  )
    throw deps.forbiddenError.message("This group isn't accessible.");

  // A member can leave. Only an admin changes anyone else.
  if (!isAdmin && payload.principals.some((p) => !same(p, context.principal)))
    throw deps.forbiddenError.message("This group isn't accessible.");

  // An admin can't leave or step down on their own, so the admin who acts is
  // still one afterwards.
  if (isAdmin && payload.principals.some((p) => same(p, context.principal)))
    throw deps.forbiddenError.message(
      "Another admin has to remove you from this group."
    );

  // Each principal with the roles they are to lose: the admin role if named,
  // or with none named both rungs, which puts them out of the group.
  const subject = {
    root,
    domain: "group",
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };
  const changes = [];
  for (const principal of payload.principals) {
    const held = await heldIn({ principal, root, aggregateFn });
    const listed = admins.includes(principal.root);
    if (!held.length && !listed) continue;
    const holdsAdmin = held.some((role) => role.id == "GroupAdmin");
    // On the list and not yet holding the role: the promotion is on its
    // way. Changed now, the two could land in either order and leave the
    // role behind.
    if (listed && !holdsAdmin)
      throw deps.conflictError.message(
        "This principal's last change is still being written. Try again in a moment."
      );
    const ids = !principal.roles
      ? ["GroupMember", "GroupAdmin"]
      : principal.roles.includes("GroupAdmin") && holdsAdmin
      ? ["GroupAdmin"]
      : [];
    if (ids.length)
      changes.push({ principal, roles: ids.map((id) => ({ id, subject })) });
  }

  // If there is nothing to change, return.
  if (!changes.length) return;

  return {
    events: [
      // One event per principal: leaving and losing a role are the same act.
      ...changes.map(({ principal, roles }) => ({
        domain: "principal",
        service: process.env.SERVICE,
        network: process.env.NETWORK,
        action: "remove-roles",
        root: principal.root,
        payload: { roles },
      })),

      // Takes everyone changed off the group's list of admins, on it or not.
      // It has to land on the group's next number, so of two changes read
      // from the same state only one is written, and the other writes
      // nothing, roles included.
      {
        action: "remove-admins",
        root,
        correctNumber: groupAggregate.lastEventNumber + 1,
        payload: { admins: changes.map(({ principal }) => principal.root) },
      },
    ],
  };
};
