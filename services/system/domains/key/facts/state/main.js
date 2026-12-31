import { invalidCredentials } from "@blossm/errors";

// One answer for every key that authenticates nothing, whatever the reason.
const refused = () => invalidCredentials.message("This key isn't valid.");

export default async ({ root, aggregateFn, readFactFn }) => {
  const aggregate = await aggregateFn(root, {
    domain: "key",
    service: "system",
  });

  // A revoked key authenticates nothing.
  if (aggregate.state.revoked) throw refused();

  // Nor does a key belonging to a suspended (or missing) node.
  const { domain } = aggregate.state;
  if (domain?.name == "node" && domain?.root) {
    const nodeAggregate = await aggregateFn(domain.root, {
      domain: "node",
      service: domain.service || "system",
      ...(domain.network && { network: domain.network }),
      notFoundThrows: false,
    });
    if (!nodeAggregate || nodeAggregate.state.suspended) throw refused();
  }

  // Nor does a key whose node's scene is deleted, or whose principal is no
  // longer in that scene's group. `scene.deleted` owns both, and answers
  // them for a person's token on every strict route. Only its `false` lets
  // the key through: a failure to ask is thrown, and nothing is let through.
  const { scene, principal } = aggregate.state;
  let deleted;
  try {
    deleted = (
      await readFactFn({
        name: "deleted",
        domain: "scene",
        service: "core",
        context: { scene, principal },
      })
    )?.body;
  } catch (err) {
    // The principal is out of the group, or there is no such scene.
    if (err.statusCode != 401 && err.statusCode != 404) throw err;
    throw refused();
  }
  if (deleted !== false) throw refused();

  return {
    response: {
      root,
      secret: aggregate.state.secret,
      scene,
      principal,
      network: aggregate.state.network,
      domain: aggregate.state.domain,
    },
  };
};
