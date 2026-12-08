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
  // An email's claim, on a root worked out from the address: the one account
  // that has it. Its state is the address's HMAC and that account.
  "claim-email": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // The address a username account has, written together with its claim.
  "set-email": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // The second proof an account asks for at sign-in, turned on and off. Each
  // writes `twoFactor` whole.
  "enable-two-factor": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "disable-two-factor": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // An authenticator app as the second proof: its secret waiting for a
  // first code, the secret confirmed with its recovery codes, the step of a
  // code accepted, the recovery codes left after one was used, and new
  // ones. Each writes only the fields it changes, and a list whole.
  "begin-authenticator": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "enable-authenticator": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "record-totp-step": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "use-recovery-code": (state, payload) => ({
    ...state,
    ...payload,
  }),
  "regenerate-recovery-codes": (state, payload) => ({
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
