import deps from "./deps.js";

const rule = "register.scene.core";

const digest = (parts) =>
  deps.createHash("sha256").update(JSON.stringify(parts)).digest();

// A subject has one scene. The scene's root is worked out from its subject,
// so a second registration lands on the same root, where the store refuses
// it. Shaped as a version 4 UUID, which is what a root is checked to be.
const rootFor = ({ root, domain, service, network }) => {
  const hash = digest([network, service, domain, root]);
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

// What a scene keeps of the session that registered it: enough to know that
// session again, and nothing that names it.
const hashOf = ({ root, service, network }) =>
  digest([network, service, root]).toString("hex");

// What makes the founder the group's first admin and lets their network
// reach the group.
const founding = ({ principal, group, network }) => [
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
      networks: [network],
    },
  },
];

// Run because a scene's `register` event was saved: by the request that saved
// it, before it answers, and by that event's notice until the work is stored
// as done. `operation.source` is the stored event and `operation.id` its hash.
// Everything written is taken from that event, so a second run writes the
// same. No token is signed here: a notice has nobody to hand one to.
const found = async ({
  operation: { id, source },
  context,
  commandFn,
  logEventsFn,
}) => {
  const { group, principal, foundingNetwork } = source.payload;
  const [roles, ...foundation] = founding({
    principal,
    group,
    network: foundingNetwork,
  });

  await logEventsFn([roles], { step: "founder-roles" });
  await logEventsFn(foundation, { step: "group-foundation" });

  // A session that had no principal is given the founder's. It signs nothing.
  if (!context.principal)
    await commandFn({
      domain: "session",
      name: "upgrade",
      payload: { principal },
      step: "session-upgrade",
    });

  return {
    events: [
      {
        action: "complete",
        root: source.headers.root,
        correctNumber: source.headers.number + 1,
        // References only.
        payload: {
          source: id,
          scene: {
            root: source.headers.root,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
          group,
          principal,
        },
      },
    ],
  };
};

export default async ({
  operation,
  payload,
  context,
  // `completeOnly` is for a command that registers a scene as a step of its
  // own work for an event: the scene is finished and no token is signed.
  options: { completeOnly } = {},
  commandFn,
  aggregateFn,
  logEventsFn,
}) => {
  if (operation) return found({ operation, context, commandFn, logEventsFn });

  // Entering a scene writes its subject into the token under the subject's
  // domain name. A subject called "key" or "connection" would make a
  // person's token read as a node's, and one called "account" would put an
  // account of the caller's choosing on a session that has none.
  if (["key", "connection", "account"].includes(payload.subject.domain))
    throw deps.badRequestError.message("A scene's subject can't have this domain.");

  // A caller with no principal is given one on its session, once the scene
  // is written. With no session either, that could never be finished.
  if (!context.principal && !context.session)
    throw deps.forbiddenError.message("This context is forbidden.");

  const sceneRoot = rootFor(payload.subject);
  const initiator = context.session && hashOf(context.session);

  // What a registered scene is answered with, the first time and every time
  // it is asked for again. It runs once the work above is stored as done,
  // whoever did it, and `completion` is that stored `complete` event.
  const thenFn = async ({ completion }) => {
    const { scene, group, principal } = completion.payload;

    // A session that already has a principal keeps it.
    if (context.principal) return { response: { receipt: { scene, group } } };

    const response = { receipt: { scene, group, principal } };
    if (completeOnly) return { response };

    // Sign a token for the session as it is now stored. Nothing is written,
    // so asking again signs another for the same session and expiry.
    const {
      body: { _tokens, context: newContext },
    } = await commandFn({
      domain: "session",
      name: "access",
      context: { ...context, principal },
    });

    return {
      response: { ...response, context: newContext },
      tokens: _tokens,
    };
  };

  // What is answered once the scene's `register` is stored, whoever stored
  // it: the work above is finished for that event if it was not, and
  // `thenFn` answers from its completion.
  const registered = {
    afterCommit: { rule, event: { root: sceneRoot, number: 0 } },
    statusCode: 202,
    thenFn,
  };

  // Registering again is answered with the scene that is there, to whoever
  // registered it: its founder, or the session it was registered from, which
  // may never have got the token that names the founder. Anyone else is
  // refused.
  const pickUp = ({ state: { principal, initiator: registeredBy } }) => {
    if (
      !(context.principal && context.principal.root == principal?.root) &&
      !(initiator && initiator == registeredBy)
    )
      throw deps.conflictError.message("This subject already has a scene.");
    return registered;
  };

  const existing = await aggregateFn(sceneRoot, { notFoundThrows: false });
  if (existing) return pickUp(existing);

  const group = {
    root: deps.uuid(),
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };

  // Get the principal from the session's context, or make a new one.
  const principal = context.principal || {
    root: deps.uuid(),
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  };

  try {
    // The scene, written before anything else. It names everything the work
    // above needs: who founds it, its group, and the network the group lets
    // in. Written here and not handed back to be written, so that a refused
    // number can be answered below.
    await logEventsFn([
      {
        action: "register",
        root: sceneRoot,
        payload: {
          subject: payload.subject,
          group,
          principal,
          foundingNetwork: context.network || process.env.NETWORK,
          ...(initiator && { initiator }),
        },
        groupsAdded: [group],
        correctNumber: 0,
      },
    ]);
  } catch (error) {
    if (error.statusCode != 412) throw error;
    // Another registration of this subject wrote the scene between the read
    // above and this write: the same work run for a request and for its
    // notice at one moment, or another caller. It made its own group and
    // principal, and those are the scene's. This caller is answered as it
    // would be had it asked a moment later.
    const winner = await aggregateFn(sceneRoot, { notFoundThrows: false });
    if (!winner) throw error;
    return pickUp(winner);
  }

  return registered;
};
