import deps from "./deps.js";

export default async ({ payload, context, aggregateFn }) => {
  // Get the scene and the principal's roles.
  const [sceneAggregate, principalAggregate] = await Promise.all([
    aggregateFn(payload.scene.root),
    aggregateFn(context.principal.root, {
      domain: "principal",
      notFoundThrows: false,
    }),
  ]);

  // If the scene has already been deleted, return.
  if (sceneAggregate.state.deleted) return;

  // Only an admin of this scene's group deletes it. The gateway only checks
  // that the caller administers some group.
  const group = sceneAggregate.state.group;
  if (
    !((principalAggregate && principalAggregate.state.roles) || []).some(
      (role) =>
        role.id == "GroupAdmin" &&
        role.subject.domain == "group" &&
        role.subject.root == group.root &&
        role.subject.service == group.service &&
        role.subject.network == group.network
    )
  )
    throw deps.forbiddenError.message("This scene isn't accessible.");

  return {
    events: [
      // Delete the scene.
      {
        root: payload.scene.root,
        action: "delete",
        payload: { deleted: deps.stringDate() },
      },
    ],
  };
};
