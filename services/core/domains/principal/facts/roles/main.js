export default async ({ query, context, aggregateFn }) => {
  const aggregate = await aggregateFn(context.principal.root);

  // A network is told the roles whose subject is on it. It is also told the
  // caller's roles in the group their token names, if that group is on this
  // network and lists the network that asks: this is how a network built on
  // this one weighs what a member of a group here may do there. The group
  // comes from the signed token, never from the request.
  const asked = context.group;
  const group =
    asked &&
    asked.network == process.env.NETWORK &&
    asked.network != context.network &&
    (await aggregateFn(asked.root, { domain: "group", notFoundThrows: false }));
  const open =
    group && (group.state.networks || []).includes(context.network);
  const inAskedGroup = (role) =>
    open &&
    role.subject.domain == "group" &&
    role.subject.root == asked.root &&
    role.subject.service == asked.service &&
    role.subject.network == asked.network;

  const roles = (aggregate.state.roles || []).filter(
    (role) =>
      (role.subject.network == context.network || inAskedGroup(role)) &&
      (!query.includes ||
        query.includes.some(
          (i) =>
            (!i.subject.root ||
              role.subject.root == "*" ||
              i.subject.root == role.subject.root) &&
            (!i.subject.domain ||
              role.subject.domain == "*" ||
              i.subject.domain == role.subject.domain) &&
            (!i.subject.service ||
              role.subject.service == "*" ||
              i.subject.service == role.subject.service)
        ))
  );

  return { response: roles };
};
