import deps from "./deps.js";

// How many principals one request may name. A group has no size limit: its
// members are not kept together anywhere.
const perRequest = 100;

// Adds principals to a group, or makes a group with them in it. What is sent
// is checked here. Who may add, and everything that is written, is
// `group.change-principals`'s: its answer is passed on as it is.
export default async ({ payload, root, commandFn }) => {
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

  const { statusCode, body } = await commandFn({
    domain: "group",
    name: "change-principals",
    ...(root && { root }),
    options: { operation: "add", principals: payload.principals },
  });

  return {
    statusCode,
    // A new group is named in the receipt.
    ...(body?.receipt && { response: { receipt: body.receipt } }),
  };
};
