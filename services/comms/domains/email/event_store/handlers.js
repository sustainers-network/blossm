export default {
  complete: (state, payload) => ({
    ...state,
    ...payload,
  }),
  // No longer written by any command. The development store
  // holds older events of it, and the scheduled block job replays every root
  // that has no snapshot yet, failing the whole block on an action with no
  // handler. One block snapshots only some roots, so a block built after this
  // deploys does not prove the old roots are covered. Remove only once the
  // store's tables are cleared, or every root holding this action has a
  // snapshot.
  "send-auth-code": (state) => state,
};
