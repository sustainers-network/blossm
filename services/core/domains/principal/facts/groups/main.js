// The groups a principal is in: every group they hold a role in. View stores
// ask this to show a caller only what their groups may see.
export default async ({ context, aggregateFn }) => {
  const principal = await aggregateFn(context.principal.root, {
    notFoundThrows: false,
  });

  const groups = {};
  for (const { subject } of (principal && principal.state.roles) || [])
    if (subject.domain == "group")
      groups[`${subject.root}:${subject.service}:${subject.network}`] = {
        root: subject.root,
        service: subject.service,
        network: subject.network,
      };

  return { response: Object.values(groups) };
};
