import deps from "./deps.js";

// How many times the delete is tried when the scene's number keeps being
// taken. After that the refusal is the caller's to see.
const tries = 3;

export default async ({ payload, context, aggregateFn, logEventsFn }) => {
  // Another writer can take the scene's next number between the read and
  // the write: a second delete at the same moment, or the completion of the
  // scene's registration. So the scene is read again after a refused number,
  // and everything below is decided again from what it holds then.
  for (let attempt = 1; ; attempt++) {
    const sceneAggregate = await aggregateFn(payload.scene.root);

    // If the scene has already been deleted, return.
    if (sceneAggregate.state.deleted) return;

    // A scene that `scene.register` has written and not yet finished can't be
    // deleted: its `complete` is numbered right after its `register`, and a
    // delete in between would take that number for good. The registration
    // finishes within moments, and the delete can then be sent again.
    if (sceneAggregate.state.principal && !sceneAggregate.state.source)
      throw deps.conflictError.message(
        "This scene is still being registered. Try again in a moment.",
        {
          info: { reason: "registering" },
        }
      );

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

    try {
      // Delete the scene. Numbered, so it is written before the command
      // answers.
      await logEventsFn([
        {
          root: payload.scene.root,
          action: "delete",
          correctNumber: sceneAggregate.lastEventNumber + 1,
          payload: { deleted: deps.stringDate() },
        },
      ]);
      return { statusCode: 202 };
    } catch (error) {
      if (error.statusCode != 412 || attempt == tries) throw error;
    }
  }
};
