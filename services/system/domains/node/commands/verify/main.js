import deps from "./deps.js";

// A node proves it speaks for the network it registered with by publishing
// its own root in that domain's DNS, which only the domain's owner can do:
//
//   _blossm.<network>  TXT  "blossm-node=<node root>"
export default async ({ context, aggregateFn, logEventsFn }) => {
  const node = context.node;

  const nodeAggregate = await aggregateFn(node.root);

  // If the node has already been verified, return.
  if (nodeAggregate.state.verified) return;

  // A node that `node.register` has written and not yet finished can't be
  // verified: its `complete` is numbered right after its `register`, and a
  // verify in between would take that number for good. `complete` is what
  // gives a node its scene. The registration finishes within moments, and the
  // verify can then be sent again.
  if (!nodeAggregate.state.scene)
    throw deps.conflictError.message(
      "This node is still being registered. Try again in a moment.",
      {
        info: { reason: "registering" },
      }
    );

  const record = `_blossm.${nodeAggregate.state.network}`;
  const value = `blossm-node=${node.root}`;

  // Local networks have no DNS to ask.
  if (process.env.NODE_ENV != "local") {
    // A long TXT value arrives in chunks. No record at all is a failed lookup.
    const found = await deps.resolveTxt(record).catch(() => []);
    if (!found.some((chunks) => chunks.join("") == value))
      throw deps.badRequestError.message(
        "The network's DNS doesn't name this node yet.",
        { info: { record, type: "TXT", value } }
      );
  }

  await logEventsFn([
    {
      action: "verify",
      root: node.root,
      correctNumber: nodeAggregate.lastEventNumber + 1,
      payload: { verified: deps.stringDate() },
    },
  ]);

  return { statusCode: 202 };
};
