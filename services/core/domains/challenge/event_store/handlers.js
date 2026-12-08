// How many request times a count keeps. The issue command's highest limit, the
// one on an email whoever asks, must not be more than this, and neither must
// the password command's limit.
const KEPT_REQUESTS = 20;

export default {
  // A count of challenge requests, of passwords tried or of second proofs
  // asked for. Its aggregate is keyed by the email, the identity a recovery
  // was asked for or the username's account, alone or with the caller's
  // address, not by a challenge. Each time is kept beside the id of its
  // request, in the same place of the two lists, so that one request can be
  // taken back.
  request: (state, payload) => {
    return {
      ...state,
      requests: [...(state.requests || []), payload.requested].slice(
        -KEPT_REQUESTS
      ),
      requestIds: [...(state.requestIds || []), payload.requestId].slice(
        -KEPT_REQUESTS
      ),
    };
  },
  // One counted request taken back, by its id: a password that was then
  // found right, or a second proof that was then answered right. Every other
  // request stays counted, and an id the count does not hold takes nothing
  // back.
  "release-request": (state, payload) => {
    const kept = (_, index) => state.requestIds[index] != payload.requestId;
    return {
      ...state,
      requests: state.requests.filter(kept),
      requestIds: state.requestIds.filter(kept),
    };
  },
  issue: (state, payload) => {
    return {
      ...state,
      ...payload,
    };
  },
  answer: (state, payload) => {
    return {
      ...state,
      ...payload,
    };
  },
  // A password found right, for one session. It can be found right again
  // after a proof whose merge went stale, or whose second proof ran out, and
  // the new proof is then the current one: how the one before ended, what it
  // carried, the second proof it asked for and the account that one was
  // to be checked against are dropped, so that the state
  // never says a proof ended that has not, or asks for what the new one does
  // not. Everything else is kept, the count of pickups among it.
  authenticate: (
    // eslint-disable-next-line no-unused-vars
    { source, outcome, session, principal, account, events, required, factorAccount, ...state },
    payload
  ) => {
    return {
      ...state,
      ...payload,
    };
  },
  complete: (state, payload) => {
    return {
      ...state,
      ...payload,
    };
  },
  // A try at picking up an accepted answer or password, counted before the
  // code or password is compared.
  pickup: (state) => {
    return {
      ...state,
      pickupAttempts: (state.pickupAttempts || 0) + 1,
    };
  },
  fail: (state) => {
    return {
      ...state,
      attempts: (state.attempts || 0) + 1,
    };
  },
};
