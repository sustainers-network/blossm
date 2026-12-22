import assert from "node:assert/strict";

import main from "../../main.js";
import deps from "../../deps.js";

// What the challenge store does with the events this command writes. The
// build of a procedure holds only that procedure's files, so the store's own
// handlers can't be imported here.
const handlers = {
  request: (state, { requested, requestId }) =>
    state.requestIds.includes(requestId)
      ? state
      : {
          ...state,
          requests: [...state.requests, requested],
          requestIds: [...state.requestIds, requestId],
        },
  "reserve-request": (state, held) => ({
    ...state,
    reservations: [...state.reservations, held],
  }),
  "commit-request": (state, { requestId }) => {
    const mine = state.reservations.find((held) => held.requestId == requestId);
    return handlers.request(
      { ...state, reservations: state.reservations.filter((held) => held != mine) },
      mine
    );
  },
  "release-request": (state, { requestId }) => ({
    requests: state.requests.filter((_, i) => state.requestIds[i] != requestId),
    requestIds: state.requestIds.filter((id) => id != requestId),
    reservations: state.reservations.filter((held) => held.requestId != requestId),
  }),
};

const stale = () =>
  Object.assign(new Error("Event number incorrect."), { statusCode: 412 });
const caller = (number) => String(number).padStart(64, "0");
const identity = "some-account-root";
const ago = (minutes) => new Date(Date.now() - minutes * 60 * 1000).toISOString();

const thrownBy = async (fn) => {
  try {
    await fn();
  } catch (e) {
    return e;
  }
};

// A store that numbers each root's events and refuses a number that is
// taken, and the command asked through it.
const fixture = () => {
  const roots = new Map();
  const writes = [];
  const fail = {};
  let ids = 0;
  const events = (root) => roots.get(root) ?? roots.set(root, []).get(root);
  const aggregateFn = async (root) => {
    // As the store does when a read waits its turn.
    await Promise.resolve();
    const written = events(root);
    return written.length
      ? {
          lastEventNumber: written.length - 1,
          state: written.reduce(
            (state, { action, payload }) => handlers[action](state, payload),
            { requests: [], requestIds: [], reservations: [] }
          ),
        }
      : undefined;
  };
  const logEventsFn = async (batch) => {
    await Promise.resolve();
    if (fail.error && (fail.times ?? Infinity) > 0) {
      if (fail.times) fail.times--;
      throw fail.error;
    }
    // One transaction: all of it or none.
    for (const { root, correctNumber } of batch)
      if (correctNumber != undefined && correctNumber != events(root).length)
        throw stale();
    for (const event of batch) events(event.root).push(event);
    writes.push(batch);
  };
  const ask = (options, callerHmac = caller(7)) =>
    main({
      options,
      callerHmac,
      aggregateFn,
      logEventsFn,
      generateRootFn: () => `some-id-${++ids}`,
    });
  const reserve = async (callerHmac, given = identity) =>
    (await ask({ operation: "reserve", kind: "password", identity: given }, callerHmac))
      .response.reservation;
  return {
    ask,
    reserve,
    fail,
    writes,
    seed: (root, written) => events(root).push(...written),
    state: async (root) => (await aggregateFn(root))?.state,
  };
};

describe("The counts that limit a sign-in", () => {
  let pause;
  let pauses;
  beforeEach(() => {
    pause = deps.pause;
    pauses = 0;
    deps.pause = async () => void pauses++;
  });
  afterEach(() => {
    deps.pause = pause;
  });

  describe("a place for a password", () => {
    it("is held, numbered, with everyone's tries counted in the same write, and answered with where it is", async () => {
      const f = fixture();

      const result = await f.ask({ operation: "reserve", kind: "password", identity });

      const { root, requestId } = result.response.reservation;
      assert.equal(result.statusCode, 200);
      assert.equal(f.writes.length, 1);
      const [[mine, everyone]] = f.writes;
      assert.equal(mine.root, root);
      assert.equal(mine.action, "reserve-request");
      assert.equal(mine.correctNumber, 0);
      assert.deepEqual(Object.keys(mine.payload), ["requested", "requestId"]);
      assert.equal(mine.payload.requestId, requestId);
      // Everyone's: another root, not numbered, an id of its own.
      assert.equal(everyone.action, "request");
      assert.notEqual(everyone.root, root);
      assert.equal(everyone.correctNumber, undefined);
      assert.notEqual(everyone.payload.requestId, requestId);
      assert.deepEqual((await f.state(root)).requests, []);
      // The caller and the account are in the root only, hashed.
      assert(!JSON.stringify(f.writes).includes(caller(7)));
      assert(!JSON.stringify(f.writes).includes(identity));
    });

    it("is on a count of the caller together with the account, and requests with no caller named share one", async () => {
      const f = fixture();
      const roots = [];
      for (const [callerHmac, given] of [
        [caller(7)],
        [caller(7)],
        [caller(8)],
        [null],
        [null],
        [caller(7), "some-other-account-root"],
      ])
        roots.push((await f.reserve(callerHmac, given)).root);

      assert.equal(roots[0], roots[1]);
      assert.equal(roots[3], roots[4]);
      assert.equal(new Set(roots).size, 4);
    });

    it("is refused, with nothing written and no waiting, once five are counted in the window, and given again when one leaves it", async () => {
      const f = fixture();
      const { root } = await f.reserve();
      f.seed(
        root,
        [14, 14, 14, 14].map((minutes, index) => ({
          action: "request",
          payload: { requested: ago(minutes), requestId: `wrong-${index}` },
        }))
      );
      // The fifth is the one held above, found wrong.
      await f.ask({ operation: "commit", reservation: { root, requestId: "some-id-1" } });
      const written = f.writes.length;

      const error = await thrownBy(f.reserve);

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.toJSON().info, { reason: "requests" });
      assert.equal(f.writes.length, written);
      assert.equal(pauses, 0);

      // Another caller, and another account, have counts of their own.
      await f.reserve(caller(8));
      await f.reserve(caller(7), "some-other-account-root");

      const other = fixture();
      const { root: same } = await other.reserve();
      other.seed(
        same,
        [16, 14, 14, 14, 14].map((minutes, index) => ({
          action: "request",
          payload: { requested: ago(minutes), requestId: `wrong-${index}` },
        }))
      );
      await other.ask({ operation: "release", reservation: { root: same, requestId: "some-id-1" } });
      await other.reserve();
    });

    it("is never one of more than five held and counted together: six asked at one moment hold five", async () => {
      const f = fixture();

      const results = await Promise.all(
        Array.from({ length: 6 }, () => thrownBy(f.reserve).then((e) => e))
      );

      // Five were answered a place, by `reserve`, so `thrownBy` gave nothing.
      const refused = results.filter(Boolean);
      assert.equal(refused.length, 1);
      assert.deepEqual(refused[0].toJSON().info, { reason: "requests" });
      const [[{ root }]] = f.writes;
      assert.equal((await f.state(root)).reservations.length, 5);
    });

    it("waits while every place is held by a password being compared, and takes the place one gives back", async () => {
      const f = fixture();
      const held = [];
      for (let i = 0; i < 5; i++) held.push(await f.reserve());
      // One of the five is found right while the sixth waits.
      deps.pause = async () => {
        if (++pauses == 3) await f.ask({ operation: "release", reservation: held[0] });
      };

      const sixth = await f.reserve();

      assert.equal(pauses, 3);
      const state = await f.state(sixth.root);
      assert.equal(state.reservations.length, 5);
      assert(state.reservations.some(({ requestId }) => requestId == sixth.requestId));
    });

    it("is refused after waiting when places are still held, and one found wrong meanwhile ends the wait at once", async () => {
      const f = fixture();
      const held = [];
      for (let i = 0; i < 5; i++) held.push(await f.reserve());
      const written = f.writes.length;

      const error = await thrownBy(f.reserve);

      assert.deepEqual(error.toJSON().info, { reason: "requests" });
      assert.equal(pauses, 15);
      assert.equal(f.writes.length, written);

      // Four counted and one still held: a place is waited for. All five
      // counted: it is refused without waiting.
      for (const reservation of held.slice(0, 4))
        await f.ask({ operation: "commit", reservation });
      pauses = 0;
      deps.pause = async () => {
        if (++pauses == 2) await f.ask({ operation: "commit", reservation: held[4] });
      };
      assert.equal((await thrownBy(f.reserve)).statusCode, 409);
      assert.equal(pauses, 2);
    });

    it("stays held, and keeps its place taken, until the time it was held leaves the window", async () => {
      const f = fixture();
      const { root } = await f.reserve();
      f.seed(
        root,
        [14, 14, 14, 14].map((minutes, index) => ({
          action: "reserve-request",
          payload: { requested: ago(minutes), requestId: `abandoned-${index}` },
        }))
      );
      assert.equal((await thrownBy(f.reserve)).statusCode, 409);

      // Five abandoned holds refuse immediately without waiting.
      const abandoned = fixture();
      const { root: abandonedRoot } = await abandoned.reserve();
      abandoned.seed(
        abandonedRoot,
        [1, 1, 1, 1, 1].map((minutes, index) => ({
          action: "reserve-request",
          payload: { requested: ago(minutes), requestId: `stale-${index}` },
        }))
      );
      pauses = 0;
      const fastFail = await thrownBy(abandoned.reserve);
      assert.equal(fastFail.statusCode, 409);
      assert.equal(pauses, 0);

      const other = fixture();
      const { root: same } = await other.reserve();
      other.seed(
        same,
        [16, 14, 14, 14].map((minutes, index) => ({
          action: "reserve-request",
          payload: { requested: ago(minutes), requestId: `abandoned-${index}` },
        }))
      );
      await other.reserve();
    });

    it("passes on a failure of the store that is not a taken number", async () => {
      const f = fixture();
      f.fail.error = Object.assign(new Error("Down."), { statusCode: 503 });

      assert.equal(await thrownBy(f.reserve), f.fail.error);
    });
  });

  describe("a held place found wrong", () => {
    it("is counted at the time it was held, numbered, and counted no second time", async () => {
      const f = fixture();
      const reservation = await f.reserve();
      const [[{ payload }]] = f.writes;

      const result = await f.ask({ operation: "commit", reservation });

      assert.deepEqual(result, { statusCode: 204 });
      assert.deepEqual(f.writes[1], [
        {
          root: reservation.root,
          correctNumber: 1,
          action: "commit-request",
          payload: { requestId: reservation.requestId },
        },
      ]);
      assert.deepEqual(await f.state(reservation.root), {
        requests: [payload.requested],
        requestIds: [reservation.requestId],
        reservations: [],
      });

      await f.ask({ operation: "commit", reservation });
      assert.equal(f.writes.length, 2);
    });

    it("is counted at the count's number as it is then, however many times that number is taken", async () => {
      const f = fixture();
      const mine = await f.reserve();
      // Others of the same caller write to the count meanwhile.
      await f.reserve();
      await f.reserve();
      f.fail.error = stale();
      f.fail.times = 3;

      await f.ask({ operation: "commit", reservation: mine });

      assert.equal(f.writes.at(-1)[0].correctNumber, 3);
      assert.deepEqual((await f.state(mine.root)).requestIds, [mine.requestId]);
    });

    it("fails as nothing a person is told about a password when it was never held", async () => {
      const f = fixture();

      const error = await thrownBy(() =>
        f.ask({
          operation: "commit",
          reservation: { root: "some-count-root", requestId: "some-unknown-id" },
        })
      );

      assert.equal(error.statusCode, 500);
      assert.deepEqual(f.writes, []);
    });
  });

  describe("a place taken back", () => {
    it("is gone, held or counted, by its id alone, and answered only once that is written", async () => {
      const f = fixture();
      const right = await f.reserve();
      const wrong = await f.reserve();
      await f.ask({ operation: "commit", reservation: wrong });

      assert.deepEqual(await f.ask({ operation: "release", reservation: right }), {
        statusCode: 204,
      });
      assert.deepEqual(f.writes.at(-1)[0].payload, { requestId: right.requestId });
      assert.deepEqual((await f.state(right.root)).reservations, []);
      assert.deepEqual((await f.state(right.root)).requestIds, [wrong.requestId]);

      await f.ask({ operation: "release", reservation: wrong });
      assert.deepEqual((await f.state(right.root)).requestIds, []);

      f.fail.error = Object.assign(new Error("Down."), { statusCode: 503 });
      assert.equal(
        await thrownBy(() => f.ask({ operation: "release", reservation: right })),
        f.fail.error
      );
    });

    it("is written again while its number is taken: five given back at one moment are all gone", async () => {
      const f = fixture();
      const held = [];
      for (let i = 0; i < 5; i++) held.push(await f.reserve());

      await Promise.all(
        held.map((reservation) => f.ask({ operation: "release", reservation }))
      );

      assert.deepEqual((await f.state(held[0].root)).reservations, []);
    });
  });

  describe("a place for a second proof", () => {
    const flow = (f, requestId, callerHmac) =>
      f.ask({ operation: "reserve", kind: "factor", identity, requestId }, callerHmac);

    it("is counted at once under the id it is given, on a count of its own, with nothing counted for everyone", async () => {
      const f = fixture();

      const result = await flow(f, "some-challenge-root");

      const { root, requestId } = result.response.reservation;
      assert.equal(result.statusCode, 200);
      assert.equal(requestId, "some-challenge-root");
      assert.equal(f.writes.length, 1);
      assert.equal(f.writes[0].length, 1);
      assert.equal(f.writes[0][0].action, "request");
      assert.equal(f.writes[0][0].correctNumber, 0);
      assert.notEqual(root, (await f.reserve()).root);
    });

    it("is one place however often and however much at one moment it is asked for under one id", async () => {
      const f = fixture();

      const results = await Promise.all(
        Array.from({ length: 4 }, () => flow(f, "some-challenge-root"))
      );
      results.push(await flow(f, "some-challenge-root"));

      assert.equal(f.writes.length, 1);
      for (const { response } of results)
        assert.deepEqual(response, results[0].response);
    });

    it("is refused once five are counted in the window, and never waited for", async () => {
      const f = fixture();
      for (let i = 0; i < 5; i++) await flow(f, `some-challenge-root-${i}`);

      const error = await thrownBy(() => flow(f, "some-sixth-challenge-root"));

      assert.equal(error.statusCode, 409);
      assert.deepEqual(error.toJSON().info, { reason: "requests" });
      assert.equal(pauses, 0);
      // One answered right gives its place to the next.
      await f.ask({
        operation: "release",
        reservation: (await flow(f, "some-challenge-root-0")).response.reservation,
      });
      await flow(f, "some-sixth-challenge-root");
    });
  });

  it("refuses anything else asked of it with 400 and writes nothing", async () => {
    const f = fixture();

    for (const options of [
      undefined,
      { operation: "reset", kind: "password", identity },
      { operation: "reserve", kind: "email", identity },
      { operation: "reserve", kind: "toString", identity },
    ])
      assert.equal((await thrownBy(() => f.ask(options))).statusCode, 400);
    assert.deepEqual(f.writes, []);
  });
});
