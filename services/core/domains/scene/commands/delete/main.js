import deps from "./deps.js";

export default async ({ payload, context, aggregateFn }) => {
  const sceneAggregate = await aggregateFn(payload.scene.root);

  // If the scene has already been deleted, return.
  if (sceneAggregate.state.deleted) return;

  // Only an admin of this scene's group deletes it. The gateway only checks
  // that the caller administers some group. Read from the group's own list,
  // which changes in order, so an admin just put out is refused at once.
  const groupAggregate = await aggregateFn(sceneAggregate.state.group.root, {
    domain: "group",
    notFoundThrows: false,
  });
  if (
    !((groupAggregate && groupAggregate.state.admins) || []).includes(
      context.principal.root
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
