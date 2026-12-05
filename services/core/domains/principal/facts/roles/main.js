export default async ({ query, context, aggregateFn }) => {
  const aggregate = await aggregateFn(context.principal.root);

  // A network is told the roles whose subject is on it. It is also told the
  // caller's roles in one group of this network, if it asks for that group
  // by name and the group lists that network: this is how a network built
  // on this one weighs what a member of a group here may do there.
  const asked = query && query.subject;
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
