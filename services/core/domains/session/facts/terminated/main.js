export default async ({ context, aggregateFn }) => {
  const aggregate = await aggregateFn(context.session.root);
  if (
    aggregate.state.terminated != undefined ||
    aggregate.state.compromised != undefined
  )
    return { response: true };

  if (aggregate.state.account?.root) {
    const accountAggregate = await aggregateFn(aggregate.state.account.root, {
      domain: "account",
      service: aggregate.state.account.service,
      network: aggregate.state.account.network,
      notFoundThrows: false,
    });
    const currentVersion = accountAggregate?.state?.credentialVersion ?? 0;
    const sessionVersion = aggregate.state.credentialVersion ?? 0;
    if (
      sessionVersion < currentVersion &&
      context.session.root !== accountAggregate?.state?.credentialVersionSession
    )
      return { response: true };
  }

  return { response: false };
};
