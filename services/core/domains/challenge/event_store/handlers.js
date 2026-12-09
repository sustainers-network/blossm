// How many request times a count keeps. The issue command's highest limit, the
// one on an email whoever asks, must not be more than this, and neither must
// the password command's limit.
const KEPT_REQUESTS = 20;

// A count's requests, each time beside the id of its request, in the same
// place of the two lists.
const held = (state) => ({
  requests: state.requests || [],
  requestIds: state.requestIds || [],
  reservations: state.reservations || [],
});

// A request added to a count's counted ones, unless its id is there already.
const counted = (state, { requested, requestId }) => {
  const { requests, requestIds } = held(state);
  if (requestIds.includes(requestId)) return state;
  return {
    ...state,
    requests: [...requests, requested].slice(-KEPT_REQUESTS),
    requestIds: [...requestIds, requestId].slice(-KEPT_REQUESTS),
  };
};

export default {
  // A count of challenge requests, of passwords tried or of second proofs
  // asked for. Its aggregate is keyed by the email, the identity a recovery
  // was asked for or the username's account, alone or with the caller's
  // name, not by a challenge. Each time is kept beside the id of its
  // request, in the same place of the two lists, so that one request can be
  // taken back. A request whose id is counted already is counted no second
  // time.
  request: counted,
  // A password about to be compared, held apart from the counted requests
  // until it is found wrong (`commit-request`) or right (`release-request`).
  // `challenge.requests` writes all three, and only for a count it owns. An
  // id held or counted already is held no second time.
  "reserve-request": (state, { requested, requestId }) => {
    const { requestIds, reservations } = held(state);
    if (
      requestIds.includes(requestId) ||
      reservations.some((one) => one.requestId == requestId)
    )
      return state;
    return {
      ...state,
      reservations: [...reservations, { requested, requestId }].slice(
        -KEPT_REQUESTS
      ),
    };
  },
  // A held request found wrong: it is counted, at the time it was held. An
  // id that is not held changes nothing.
  "commit-request": (state, { requestId }) => {
    const { reservations } = held(state);
    const mine = reservations.find((one) => one.requestId == requestId);
    if (!mine) return state;
    return counted(
      {
        ...state,
        reservations: reservations.filter((one) => one != mine),
      },
      mine
    );
  },
  // One request taken back, by its id, held or counted: a password that was
  // then found right, or a second proof that was then answered right. Every
  // other request stays as it was, and an id the count does not hold takes
  // nothing back.
  "release-request": (state, { requestId }) => {
    const { requests, requestIds, reservations } = held(state);
    const kept = (_, index) => requestIds[index] != requestId;
    return {
      ...state,
      requests: requests.filter(kept),
      requestIds: requestIds.filter(kept),
      ...(state.reservations && {
        reservations: reservations.filter((one) => one.requestId != requestId),
      }),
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
  // carried, the groups it was to move, the second proof it asked for and
  // the account that one was to be checked against are dropped, so that the state
  // never says a proof ended that has not, or asks for what the new one does
  // not. Everything else is kept, the count of pickups among it.
  authenticate: (
    // eslint-disable-next-line no-unused-vars
    { source, outcome, session, principal, account, events, groupTransfers, required, factorAccount, ...state },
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
