import deps from "./deps.js";

// How many requests one caller's count takes within the window, for each
// kind: wrong passwords for one username, and second proofs asked for one
// account and not answered right. No more than the request times the store
// keeps, see the event store's handlers.
const MAX_REQUESTS = 5;
const WINDOW = 15 * 60 * 1000;

// How long a held place is expected to belong to an active password compare,
// how long a caller waits while active places are held, and how often it looks
// again. Older held places still count against the window until they expire,
// but refusing immediately avoids wasting request slots on abandoned holds.
const FRESH_HOLD_MS = 2 * 1000;
const WAIT = 100;
const MAX_WAITS = 15;

// What each kind's count is named by, and what it says when it is full.
const kinds = {
  password: {
    name: "password-attempts",
    full: "Too many passwords have been tried. Try again in a few minutes.",
  },
  factor: {
    name: "factor-flows",
    full: "Too many sign-ins have been started. Try again in a few minutes.",
  },
};

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, since a command's build holds
// only its own files. Shaped as a version 4 UUID, which is what a root is
// checked to be.
const rootFor = (parts) => {
  const hash = deps.createHash("sha256").update(JSON.stringify(parts)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

const recent = (requested) =>
  Date.now() - new Date(requested).getTime() < WINDOW;

// Writes one event to a count at the count's next number, read each time. A
// number lost to another write at the same moment is read and tried again:
// each loss is another write that landed, so the tries end. `eventFor` is
// given the count as read and answers the event, or nothing when there is
// nothing to write.
const numbered = async ({ root, eventFor, aggregateFn, logEventsFn }) => {
  for (;;) {
    const count = await aggregateFn(root, { notFoundThrows: false });
    const events = await eventFor(count?.state || {});
    if (!events) return;
    try {
      await logEventsFn(
        events.map((event, index) => ({
          ...event,
          ...(index == 0 && {
            root,
            correctNumber: count ? count.lastEventNumber + 1 : 0,
          }),
        }))
      );
      return;
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
  }
};

// The one owner of the counts that limit a sign-in: the passwords a caller
// tries for a username, and the second proofs a caller is asked for, for an
// account. `challenge.password`, `challenge.issue-factor` and
// `challenge.answer` call it, and it is on no gateway.
//
// A count is an aggregate of its own in the challenge store, on a root
// worked out from the account's root and the caller's name. Requests with
// no caller named share one count. The limit is on the caller together with
// the account, known or not. The account alone has none: nothing tells its
// owner from anyone else before a password is compared, so a limit there
// would let anyone lock the owner out.
//
// `options.operation` is what is asked:
//
// `reserve` takes a place on the count and answers where it is,
// `{ root, requestId }`. For `kind: password` the place is held and not yet
// counted: a password is compared only while it holds one. Held and counted
// places together are never more than the limit, so no more wrong passwords
// than the limit are ever compared. When the count is full of counted
// places the request is refused. When it is full only because of held
// ones, whose passwords are being compared right now, it waits and looks
// again, and is refused if none comes free. For `kind: factor` the place
// is counted at once, under the id it is given: asking again with that id
// answers the same place and counts nothing more.
//
// `commit` counts a held place, at the time it was held: its password was
// found wrong.
//
// `release` takes a place back, held or counted: its password was found
// right, or its second proof was answered right. It answers only once that
// is written.
//
// Every write is numbered at the count's next number and tried again when
// that number is taken, so none of them is lost to another at the same
// moment.
export default async ({
  // The caller's name: a keyed hash of its address that the gateway makes,
  // when the request came through one. The address itself is not passed on.
  callerHmac,
  options: { operation, kind, identity, requestId, reservation } = {},
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (operation == "commit" || operation == "release") {
    await numbered({
      root: reservation.root,
      eventFor: (state) => {
        // A place that is counted already is counted no second time. One
        // that is neither held nor counted was never reserved: the caller's
        // mistake, and nothing a person is told about their password.
        if (
          operation == "commit" &&
          !state.reservations?.some(
            ({ requestId }) => requestId == reservation.requestId
          )
        ) {
          if (state.requestIds?.includes(reservation.requestId)) return;
          throw deps.internalServerError.message("This request holds no place.");
        }
        return [
          {
            action: `${operation}-request`,
            payload: { requestId: reservation.requestId },
          },
        ];
      },
      aggregateFn,
      logEventsFn,
    });
    return { statusCode: 204 };
  }

  if (operation != "reserve" || !Object.hasOwn(kinds, kind))
    throw deps.badRequestError.message(
      "This is not something to ask of a count."
    );

  const { name, full } = kinds[kind];
  const root = rootFor([name, identity, callerHmac ?? ""]);
  const mine = requestId ?? generateRootFn();
  const refuse = () => {
    throw deps.invalidArgumentError.message(full, {
      info: { reason: "requests" },
    });
  };

  for (let waits = 0; ; waits++) {
    let held = false;
    await numbered({
      root,
      eventFor: (state) => {
        // A second proof's place is under an id of its own: asked for again,
        // it is the same place.
        if (state.requestIds?.includes(mine)) return;
        const now = Date.now();
        const counted = (state.requests || []).filter(recent).length;
        if (counted >= MAX_REQUESTS) refuse();
        const recentReservations = (state.reservations || []).filter(
          ({ requested }) => recent(requested)
        );
        const stalePending = recentReservations.filter(
          ({ requested }) => now - new Date(requested).getTime() >= FRESH_HOLD_MS
        ).length;
        if (counted + stalePending >= MAX_REQUESTS) refuse();
        if ((held = counted + recentReservations.length >= MAX_REQUESTS)) return;
        const payload = { requested: new Date().toISOString(), requestId: mine };
        return kind == "factor"
          ? [{ action: "request", payload }]
          : [
              { action: "reserve-request", payload },
              // Everyone's tries at the username together. Not numbered: it
              // refuses nobody, so it has no slot to compete for, and is
              // written with the caller's place or not at all. Nothing is
              // taken back from it: it says how many passwords a username
              // was sent, right ones among them.
              {
                root: rootFor([name, identity]),
                action: "request",
                payload: {
                  requested: payload.requested,
                  requestId: generateRootFn(),
                },
              },
            ];
      },
      aggregateFn,
      logEventsFn,
    });
    if (!held)
      return {
        response: { reservation: { root, requestId: mine } },
        statusCode: 200,
      };
    if (waits == MAX_WAITS) refuse();
    await deps.pause(WAIT);
  }
};
