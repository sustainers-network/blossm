export default {
  register: (state, payload) => ({
    ...state,
    ...payload,
  }),
  complete: (state, payload) => ({
    ...state,
    ...payload,
  }),
  // A fresh verification clears any grace-period failure or suspension state.
  // eslint-disable-next-line no-unused-vars
  verify: ({ verificationFailingSince, suspended, ...state }, payload) => ({
    ...state,
    ...payload,
  }),
  "record-verification-failure": (state, payload) => ({
    ...state,
    ...payload,
  }),
  suspend: (state, payload) => ({
    ...state,
    ...payload,
  }),
};
