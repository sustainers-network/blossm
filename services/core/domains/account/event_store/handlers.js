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
};
