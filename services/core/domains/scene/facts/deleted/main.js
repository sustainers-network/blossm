import { invalidCredentials } from "@blossm/errors";

export default async ({ context, aggregateFn }) => {
  const scene = await aggregateFn(context.scene.root);
  if (scene.state.deleted != undefined) return { response: true };

  // A token for a scene outlives the membership it was issued for, so every
  // request made with one asks here whether its principal is still in the
  // scene's group. Only a member is ever issued such a token.
  const group = await aggregateFn(scene.state.group.root, { domain: "group" });
  const caller = context.principal || {};
  if (
    !(group.state.principals || []).some(
      (p) =>
        p.root == caller.root &&
        p.service == caller.service &&
        p.network == caller.network
    )
  )
    throw invalidCredentials.message("This scene isn't accessible.");

  return { response: false };
};
