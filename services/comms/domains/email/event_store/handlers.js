export default {
  complete: (state, payload) => ({
    ...state,
    ...payload,
  }),
  // No longer written by any command. The development store
  // holds older events of it, and the scheduled block job replays every root
  // that has no snapshot yet, failing the whole block on an action with no
  // handler. Remove once a block has been built after this deploys, or the
  // store's tables are cleared.
  "send-auth-code": (state) => state,
};
