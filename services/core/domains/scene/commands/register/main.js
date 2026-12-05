import deps from "./deps.js";

export default async ({ payload, context, commandFn }) => {
  // Make a root for the new scene.
  const sceneRoot = deps.uuid();
  
  const group = {
    root: deps.uuid(),
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  }

  // Get the principal from the session's context, or make a new one.
  const principal = context.principal || {
    root: deps.uuid(),
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };

  const events = [
    // Make the principal the admin of the scene's group, so the group starts
    // with one.
    {
      domain: "principal",
      service: principal.service,
      network: principal.network,
      action: "add-roles",
      root: principal.root,
      payload: {
        roles: [
          // The founder is the group's first admin. A scene has no roles
          // of its own: what someone may do in it is their role in its group.
          ...["GroupMember", "GroupAdmin"].map((id) => ({
            id,
            subject: {
              root: group.root,
              domain: "group",
              service: group.service,
              network: group.network,
            },
          })),
        ],
      },
    },
    // Register the scene.
    {
      action: "register",
      root: sceneRoot,
      payload: {
        subject: payload.subject,
        group: group
      },
      groupsAdded: [group],
      correctNumber: 0,
    },
    // List the founder as the group's admin. The group's own commands read
    // this list to decide who may change the group.
    {
      domain: "group",
      service: group.service,
      network: group.network,
      action: "add-admins",
      root: group.root,
      payload: { admins: [principal.root] },
    },
    // Let the session's network reach the group.
    {
      domain: "group",
      service: group.service,
      network: group.network,
      action: "add-networks",
      root: group.root,
      payload: {
        networks: [context.network || process.env.NETWORK],
      },
    },
  ];

  const response = {
    receipt: {
      scene: {
        root: sceneRoot,
        service: process.env.SERVICE,
        network: process.env.NETWORK,
      },
      group
    },
  };

  // A session that already has a principal keeps it.
  if (context.principal) return { events, response };

  // Upgrade the session for the principal.
  const {
    body: { _tokens, context: newContext },
  } = await commandFn({
    domain: "session",
    name: "upgrade",
    payload: {
      principal,
    },
  });

  return {
    events,
    response: {
      ...response,
      receipt: { ...response.receipt, principal },
      context: newContext,
    },
    tokens: _tokens,
  };
};
