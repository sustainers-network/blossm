// Removes principals from a group, or takes the admin role from them. Who may
// remove whom, and everything that is written, is
// `group.change-principals`'s: its answer is passed on as it is.
export default async ({ payload, root, commandFn }) => {
  const { statusCode } = await commandFn({
    domain: "group",
    name: "change-principals",
    root,
    options: { operation: "remove", principals: payload.principals },
  });

  return { statusCode };
};
