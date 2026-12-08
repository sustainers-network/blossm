// How many registration times a count keeps. The register command's limit
// must not be more than this.
const KEPT_REQUESTS = 5;

export default {
  register: (state, payload) => ({
    ...state,
    ...payload,
  }),
  "set-password": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "register-username": (state, payload) => ({
    ...state,
    ...payload,
  }),
  complete: (state, payload) => ({
    ...state,
    ...payload,
  }),
  "claim-session": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // A count of registrations asked for. Its aggregate is keyed by the caller's
  // address, not by an account.
  request: (state, payload) => ({
    ...state,
    requests: [...(state.requests || []), payload.requested].slice(
      -KEPT_REQUESTS
    ),
  }),
};
