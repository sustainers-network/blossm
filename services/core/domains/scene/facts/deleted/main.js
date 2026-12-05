import { invalidCredentials } from "@blossm/errors";

export default async ({ context, aggregateFn }) => {
  const scene = await aggregateFn(context.scene.root);
  if (scene.state.deleted != undefined) return { response: true };

  // A token for a scene outlives the membership it was issued for, so every
  // request made with one asks here whether its principal still holds a role
  // in the scene's group. Only a member is ever issued such a token.
  const group = scene.state.group;
  const principal =
    context.principal &&
    (await aggregateFn(context.principal.root, {
      domain: "principal",
      notFoundThrows: false,
    }));
  if (
    !((principal && principal.state.roles) || []).some(
      (role) =>
        role.subject.domain == "group" &&
        role.subject.root == group.root &&
        role.subject.service == group.service &&
        role.subject.network == group.network
    )
  )
    throw invalidCredentials.message("This scene isn't accessible.");

  return { response: false };
};
