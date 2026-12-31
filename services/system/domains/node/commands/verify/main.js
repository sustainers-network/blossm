import deps from "./deps.js";

// How many times the verify is tried when the node's number keeps being
// taken. After that the refusal is the caller's to see.
const tries = 3;

// Bound DNS TXT resolution so a hanging resolver cannot pin a Cloud Run slot.
const DNS_TIMEOUT_MS = 5 * 1000;

const resolveTxtWithTimeout = async (record) => {
  let timer;
  try {
    return await Promise.race([
      deps.resolveTxt(record),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("DNS lookup timed out.")),
          DNS_TIMEOUT_MS
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

// A node proves it speaks for the network it registered with by publishing
// its own root in that domain's DNS, which only the domain's owner can do:
//
//   _blossm.<network>  TXT  "blossm-node=<node root>"
//
// The answer names the network the node was registered for, verified now or
// before. The caller is an admin of the node's own scene, who is told the
// same network by the refusal below, and it is what the DNS record that
// names the node is published under. It lets a caller that is about to make
// a key check that the node in its token is the one it means.
export default async ({ context, aggregateFn, logEventsFn }) => {
  const node = context.node;

  // Another verify at the same moment can take the node's next number
  // between the read and the write. So the node is read again after a
  // refused number, and everything below is decided again from what it holds
  // then.
  for (let attempt = 1; ; attempt++) {
    const nodeAggregate = await aggregateFn(node.root);

    const response = { network: nodeAggregate.state.network };

    // If the node is already verified and healthy (not failing re-verification
    // or suspended), there is nothing to write. If it is in the grace period
    // or suspended, re-check DNS so restoring the TXT record recovers it.
    if (
      nodeAggregate.state.verified &&
      !nodeAggregate.state.verificationFailingSince &&
      !nodeAggregate.state.suspended
    )
      return { response };

    // A node that `node.register` has written and not yet finished can't be
    // verified: its `complete` is numbered right after its `register`, and a
    // verify in between would take that number for good. The registration
    // finishes within moments, and the verify can then be sent again.
    if (!nodeAggregate.state.source)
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
      const found = await resolveTxtWithTimeout(record).catch(() => []);
      if (!found.some((chunks) => chunks.join("") == value))
        throw deps.badRequestError.message(
          "The network's DNS doesn't name this node yet.",
          { info: { record, type: "TXT", value } }
        );
    }

    try {
      await logEventsFn([
        {
          action: "verify",
          root: node.root,
          correctNumber: nodeAggregate.lastEventNumber + 1,
          payload: { verified: deps.stringDate() },
        },
      ]);
      return { statusCode: 202, response };
    } catch (error) {
      if (error.statusCode != 412 || attempt == tries) throw error;
    }
  }
};
