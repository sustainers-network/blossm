import deps from "./deps.js";

const rule = "revoke.key.system";

// Run because a key's `revoke` event was saved: by the request that saved
// it, before it answers, and by that event's notice until the work is stored
// as done. `operation.source` is the stored event and `operation.id` its
// hash. Everything taken away is named by that event, so a second run takes
// away the same. The key authenticates nothing from the moment the event is
// stored, whether or not this has run.
const cleanUp = async ({ operation: { id, source }, commandFn, logEventsFn }) => {
  const { principal, node, group } = source.payload.cleanup;

  // The key's role over the node.
  await logEventsFn(
    [
      {
        domain: "principal",
        service: "core",
        action: "remove-roles",
        root: principal.root,
        payload: {
          roles: [
            {
              id: "NodeNetwork",
              subject: {
                root: node.root,
                domain: "node",
                service: node.service,
                network: node.network,
              },
            },
          ],
        },
      },
    ],
    { step: "node-role" }
  );

  // And its place in the scene's group: everything it holds there, an
  // admin's place too if it was promoted. `group.change-principals` owns who
  // is in a group and writes it. For a key that holds nothing in the group
  // it writes nothing.
  await commandFn({
    domain: "group",
    service: group.service,
    name: "change-principals",
    root: group.root,
    options: {
      operation: "set",
      principals: [{ ...principal, roles: [] }],
    },
    step: "group-membership",
  });

  return {
    events: [
      {
        action: "complete-revocation",
        root: source.headers.root,
        correctNumber: source.headers.number + 1,
        // A reference only.
        payload: { cleaned: id },
      },
    ],
  };
};

export default async ({
  operation,
  root,
  context,
  aggregateFn,
  commandFn,
  logEventsFn,
}) => {
  if (operation) return cleanUp({ operation, commandFn, logEventsFn });

  const node = context.node;

  const keyAggregate = await aggregateFn(root);

  // Make sure the key belongs to the node the session is in.
  if (keyAggregate.state.domain.root != node.root)
    throw deps.forbiddenError.message("A key can only be revoked by its node.");

  // Already revoked. What that revocation takes away is finished here if it
  // was not: an earlier request can have stopped after the key was revoked.
  // Nothing new is written for the key.
  if (keyAggregate.state.revoked)
    return {
      afterCommit: {
        rule,
        event: { root, number: keyAggregate.state.cleanup.number },
      },
    };

  const number = keyAggregate.lastEventNumber + 1;

  return {
    events: [
      // Revoke the key. Numbered, so it is written before anything else and
      // before the answer. It names what `cleanUp` above takes away, and
      // where it is itself, for a later request to go on from.
      {
        action: "revoke",
        root,
        correctNumber: number,
        payload: {
          revoked: deps.stringDate(),
          cleanup: {
            number,
            principal: keyAggregate.state.principal,
            node: {
              root: node.root,
              service: node.service,
              network: node.network,
            },
            group: {
              root: context.group.root,
              service: context.group.service,
              network: context.group.network,
            },
          },
        },
      },
    ],
    // What the key held is taken away for the stored event before the
    // answer, which so comes only once that is stored as done.
    afterCommit: { rule, event: 0 },
  };
};
