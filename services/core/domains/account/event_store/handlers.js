// How many registration times a count keeps. The register command's limit
// must not be more than this.
const KEPT_REQUESTS = 5;

// Increments the monotonic credential version on security-sensitive account
// changes and records the acting session (if any) so sibling sessions are
// revoked while the acting session stays active.
const bumpCredential = (state, payload) => {
  // eslint-disable-next-line no-unused-vars
  const { credentialVersionSession: _previousSession, ...rest } = state;
  const { credentialVersionSession, ...fields } = payload;
  return {
    ...rest,
    ...fields,
    credentialVersion: (state.credentialVersion ?? 0) + 1,
    ...(credentialVersionSession != undefined && { credentialVersionSession }),
  };
};

export default {
  register: (state, payload) => ({
    ...state,
    ...payload,
  }),
  "set-password": (state, payload) => bumpCredential(state, payload),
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
  "enable-two-factor": (state, payload) => bumpCredential(state, payload),
  // Turning it off also drops what an authenticator app left: what it was
  // known by, its secret, the step of its last code and its recovery codes.
  // eslint-disable-next-line no-unused-vars
  "disable-two-factor": ({ authenticatorId, authenticatorSecret, totpStep, recoveryCodes, ...state }, payload) =>
    bumpCredential(state, payload),
  // An authenticator app as the second proof: its secret waiting for a
  // first code, the secret confirmed with its recovery codes, the step of a
  // code accepted, a recovery code used, and new ones. Each writes only the
  // fields it changes, and a list whole, but for the two noted.
  "begin-authenticator": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // The secret that was waiting is the account's now, and waits no longer:
  // a code can confirm it once.
  // eslint-disable-next-line no-unused-vars
  "enable-authenticator": ({ authenticatorPending, ...state }, payload) =>
    bumpCredential(state, payload),
  "record-totp-step": (state, payload) => ({
    ...state,
    ...payload,
  }),
  // Names the code by what the account keeps of it, and takes that off the
  // list, so that the event says the same whatever else was used before it.
  "use-recovery-code": (state, { recoveryCode, ...payload }) => ({
    ...state,
    ...payload,
    recoveryCodes: state.recoveryCodes.filter((kept) => kept != recoveryCode),
  }),
  "regenerate-recovery-codes": (state, payload) =>
    bumpCredential(state, payload),
  // A count of registrations asked for. Its aggregate is keyed by the caller's
  // address, not by an account.
  request: (state, payload) => ({
    ...state,
    requests: [...(state.requests || []), payload.requested].slice(
      -KEPT_REQUESTS
    ),
  }),
};
