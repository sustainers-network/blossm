export default {
  create: (state, payload) => ({
    ...state,
    ...payload,
  }),
  complete: (state, payload) => ({
    ...state,
    ...payload,
  }),
  revoke: (state, payload) => ({
    ...state,
    ...payload,
  }),
  "complete-revocation": (state, payload) => ({
    ...state,
    ...payload,
  }),
};
