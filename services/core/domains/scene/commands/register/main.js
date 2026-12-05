import deps from "./deps.js";

// A subject has one scene. The scene's root is worked out from its subject,
// so a second registration lands on the same root, where the store refuses
// it. Shaped as a version 4 UUID, which is what a root is checked to be.
const rootFor = ({ root, domain, service, network }) => {
  const hash = deps
    .createHash("sha256")
    .update(JSON.stringify([network, service, domain, root]))
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

export default async ({ payload, context, commandFn, aggregateFn }) => {
  // Entering a scene writes its subject into the token under the subject's
  // domain name. A subject called "key" or "connection" would make a
  // person's token read as a node's.
  if (["key", "connection"].includes(payload.subject.domain))
    throw deps.badRequestError.message("A scene's subject can't have this domain.");

  const sceneRoot = rootFor(payload.subject);

  // Registering again is answered with the scene that is there, if the
  // caller is who founded it: a caller that never got the first answer can
  // ask again. Anyone else is refused.
  const existing = await aggregateFn(sceneRoot, { notFoundThrows: false });
  if (existing) {
    if (
      !context.principal ||
      existing.state.founder != context.principal.root
    )
      throw deps.conflictError.message("This subject already has a scene.");
    return {
      response: {
        receipt: {
          scene: {
            root: sceneRoot,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
          group: existing.state.group,
        },
      },
    };
  }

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
        group: group,
        // Who registered it, kept so that they can ask again.
        founder: principal.root,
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
