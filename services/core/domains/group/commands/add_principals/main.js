import deps from "./deps.js";

// How many principals one request may name. A group has no size limit: its
// members are not kept together anywhere.
const perRequest = 100;

// The roles a principal holds in this group. A group's members and their
// roles live only on each principal, so one event changes one person whole.
const heldIn = async ({ principal, root, aggregateFn }) => {
  const principalAggregate = await aggregateFn(principal.root, {
    domain: "principal",
    notFoundThrows: false,
  });
  return ((principalAggregate && principalAggregate.state.roles) || [])
    .filter(
      (role) =>
        role.subject.root == root &&
        role.subject.domain == "group" &&
        role.subject.service == process.env.SERVICE &&
        role.subject.network == process.env.NETWORK
    )
    .map((role) => role.id);
};

// A principal's roles are read by its root alone, so the root alone says
// whether two are the same: naming oneself with another service or network
// is still naming oneself.
const same = (a, b) => a.root == b.root;

export default async ({ context, payload, root, aggregateFn }) => {
  // Validation lets an empty root or service through, and a network can't be
  // empty.
  if (payload.principals.some((p) => !p.roles.length || !p.root || !p.service))
    throw deps.badRequestError.message(
      "Each principal needs a root, a service, a network and a role."
    );

  if (payload.principals.length > perRequest)
    throw deps.badRequestError.message(
      `At most ${perRequest} principals can be added at a time.`
    );

  // Every member holds GroupMember. An admin holds GroupAdmin as well.
  const wanted = (roles) => [...new Set(["GroupMember", ...roles])];

  // Each principal with the roles they are to gain.
  const changes = [];

  // The group's admins as they are, and its last event's number.
  let admins = [];
  let lastEventNumber;

  if (root) {
    const groupAggregate = await aggregateFn(root);

    // Only allow adding principals from networks that the group already knows.
    if (!(groupAggregate.state.networks || []).includes(context.network))
      throw deps.forbiddenError.message("This group isn't accessible.");

    // Only an admin of the group changes who is in it. Read from the group,
    // not from the caller's roles: the group's list changes in order, so
    // someone who has just stepped down or been put out is refused at once.
    admins = groupAggregate.state.admins || [];
    lastEventNumber = groupAggregate.lastEventNumber;
    if (!admins.includes(context.principal.root))
      throw deps.forbiddenError.message("This group isn't accessible.");

    for (const principal of payload.principals) {
      // A member only gains the roles they don't hold yet.
      const held = await heldIn({ principal, root, aggregateFn });
      // Off the list and still holding the role: stepping down is on its
      // way. Promoted now, the two could land in either order and leave the
      // list and the role disagreeing.
      if (
        principal.roles.includes("GroupAdmin") &&
        !admins.includes(principal.root) &&
        held.includes("GroupAdmin")
      )
        throw deps.conflictError.message(
          "This principal's last change is still being written. Try again in a moment."
        );
      const roles = wanted(principal.roles).filter(
        (role) => !held.includes(role)
      );
      if (roles.length) changes.push({ ...principal, roles });
    }

  } else {
    // A new group always starts with its creator as an admin, so it starts with one.
    const own = payload.principals.find((p) => same(p, context.principal));
    changes.push(
      {
        root: context.principal.root,
        service: context.principal.service,
        network: context.principal.network,
        roles: wanted(["GroupAdmin", ...(own ? own.roles : [])]),
      },
      ...payload.principals
        .filter((p) => !same(p, context.principal))
        .map((p) => ({ ...p, roles: wanted(p.roles) }))
    );
  }

  // Whoever becomes an admin joins the group's list.
  const promoted = [
    ...new Set(
      changes
        .concat(payload.principals)
        .filter((p) => p.roles.includes("GroupAdmin"))
        .map((p) => p.root)
        .filter((admin) => !admins.includes(admin))
    ),
  ];

  // If there is nothing to change, return.
  if (!changes.length && !promoted.length) return;

  // Make a new root if needed.
  const groupRoot = root || deps.uuid();

  return {
    events: [
      // One event per principal: joining and gaining a role are the same act.
      ...changes.map((principal) => ({
        domain: "principal",
        service: process.env.SERVICE,
        network: process.env.NETWORK,
        action: "add-roles",
        root: principal.root,
        payload: {
          roles: principal.roles.map((role) => ({
            id: role,
            subject: {
              root: groupRoot,
              domain: "group",
              service: process.env.SERVICE,
              network: process.env.NETWORK,
            },
          })),
        },
      })),
      // Numbered in a group that exists: of two changes to its admins read
      // from the same state only one is written, and the other writes
      // nothing, roles included.
      ...(promoted.length
        ? [
            {
              action: "add-admins",
              root: groupRoot,
              ...(root && { correctNumber: lastEventNumber + 1 }),
              payload: { admins: promoted },
            },
          ]
        : []),
      // If making a new group, add the session context's network to the group.
      ...(groupRoot != root
        ? [
            {
              action: "add-networks",
              root: groupRoot,
              payload: {
                networks: [context.network],
              },
            },
          ]
        : []),
    ],
    response: {
      // If making a new group, add it to the receipt.
      ...(groupRoot != root && {
        receipt: {
          group: {
            root: groupRoot,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
        },
      }),
    },
  };
};
