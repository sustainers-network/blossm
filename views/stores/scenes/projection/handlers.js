export default {
  core: {
    // Read from the scene as it stands, so a replay ends in the same place:
    // a deleted scene has no row, whichever event is being played.
    scene: ({ state, id }) =>
      state.deleted
        ? { id, del: true }
        : { id, update: { subject: state.subject } },
  },
};
