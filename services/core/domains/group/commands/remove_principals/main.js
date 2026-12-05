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

  const own = await heldIn({ principal: context.principal, root, aggregateFn });

  // Make sure the caller is in the group.
  if (!own.length)
    throw deps.forbiddenError.message("This group isn't accessible.");

  const isAdmin = own.some((role) => role.id == "GroupAdmin");

  // A member can leave. Only an admin changes anyone else.
  if (!isAdmin && payload.principals.some((p) => !same(p, context.principal)))
    throw deps.forbiddenError.message("This group isn't accessible.");

  // An admin can't leave or step down on their own, so the admin who acts is
  // still one afterwards.
  if (isAdmin && payload.principals.some((p) => same(p, context.principal)))
    throw deps.forbiddenError.message(
      "Another admin has to remove you from this group."
    );

  // Each principal with the roles they are to lose: the ones named, or with
  // none named every role in the group, which puts them out of it.
  const changes = [];
  for (const principal of payload.principals) {
    const held = await heldIn({ principal, root, aggregateFn });
    if (!held.length) continue;
    const roles = principal.roles
      ? held.filter((role) => principal.roles.includes(role.id))
      : // Both rungs, held or not: a promotion still on its way must not
        // leave someone who was put out holding the admin role.
        ["GroupMember", "GroupAdmin"].map((id) => ({
          id,
          subject: held[0].subject,
        }));
    if (roles.length) changes.push({ principal, roles });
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

      // Marks the change on the group, and carries nothing: who lost what is
      // on each principal's event. It has to land on the group's next number,
      // so of two changes read from the same state only one is written, and
      // the other writes nothing, roles included. See RISKS.md for the
      // window this leaves.
      {
        action: "remove-principals",
        root,
        correctNumber: groupAggregate.lastEventNumber + 1,
        payload: {},
      },
    ],
  };
};
