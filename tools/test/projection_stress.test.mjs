// Whether the two views end where their events say, however the notices of
// those events reach the projections: twice, late, in any order, failing and
// sent again, and while a replay runs.
//
// What a view is to hold is one thing everywhere here: the rows an empty
// view store has after a clean replay of every committed event (the
// runtime's `rebuilt`), set against the rows it has by `differences`.
//
// The projections' handlers, the play and replay handlers and the event
// stores are the real ones. Pub/Sub, the queue a replay leaves its work on,
// the view store's table and the projection's main function are the
// runtime's models of them, see tools/runtime.mjs: a notice or a queued task
// moves only when a test moves it. So these say what the projections do with
// each order of delivery, and nothing of which orders Pub/Sub and Cloud Tasks
// produce, how often they retry, or what happens to a notice that never
// succeeds.
import assert from "node:assert/strict";
import { test } from "node:test";
import runtime from "../runtime.mjs";
import {
  SEEDS,
  prng,
  shuffled,
  differences,
  traces,
} from "../stress/invariants.mjs";
import access from "../../services/core/domains/session/commands/access/deps.js";
import groupsOf from "../../services/core/domains/principal/facts/groups/main.js";

Object.assign(access, {
  signer: async () => ({}),
  createJwt: async () => "some-signed-token",
});

const network = "local.network";
const core = "services/core/domains";
const system = "services/system/domains";
const claims = { iss: "some-iss", aud: "some-aud", exp: "some-exp" };
const names = ["sessions", "scenes"];

const start = () =>
  runtime({
    network,
    stores: [
      ...["session", "scene", "principal", "group"].map(
        (domain) => `${core}/${domain}/event_store`
      ),
      `${system}/node/event_store`,
    ],
    commands: [
      `${core}/session/commands/upgrade`,
      `${core}/session/commands/access`,
      `${core}/scene/commands/register`,
      `${core}/scene/commands/delete`,
      `${core}/group/commands/add_principals`,
      `${core}/group/commands/remove_principals`,
      `${core}/group/commands/change_principals`,
      `${core}/group/commands/apply_principal`,
      `${system}/node/commands/register`,
    ],
    views: names.map((name) => ({
      projection: `views/stores/${name}/projection`,
      store: `views/stores/${name}/view_store`,
    })),
  });

const race = (name, run, options = {}) =>
  test(name, options, async () => {
    for (const seed of SEEDS) {
      try {
        await run(prng(seed), seed);
      } catch (error) {
        throw new Error(`seed ${seed}: ${error.message}`, { cause: error });
      }
    }
  });

// What each view shows that a clean replay does not give, and lacks.
const off = async (r) => {
  const found = [];
  for (const name of names) {
    const view = r.view(name);
    for (const difference of differences(view.rows(), await view.rebuilt()))
      found.push(`${name}: ${difference}`);
  }
  return found;
};
const agreed = async (r) => assert.deepEqual(await off(r), []);

const device = (n) => ({ type: "mobile", platform: "ios", agent: `some-agent-${n}` });
const sessionOf = (n) => ({ root: `some-session-root-${n}`, service: "core", network });
const started = (r, n) =>
  r.store("core.session").write([
    { root: sessionOf(n).root, action: "start", payload: { device: device(n) } },
  ]);
const ended = (r, n) =>
  r.store("core.session").write([
    {
      root: sessionOf(n).root,
      action: "terminate",
      payload: { terminated: "2026-01-01T00:00:00.000Z" },
    },
  ]);
// A session's own scene: it registers a node, which founds a scene and the
// scene's group. Answers the scene's root.
const founded = async (r, n) => {
  const reply = await r.request("register.node.system", {
    payload: { network: `some-${n}.node-network` },
    context: { session: sessionOf(n), network },
    claims,
    idempotency: `some-idempotency-${n}`,
  });
  assert.equal(reply.statusCode, 202, reply.error?.message);
  const { principal } = (await r.store("core.session").aggregate(sessionOf(n).root)).state;
  await r.settled();
  return r
    .store("core.scene")
    .events()
    .find(
      ({ headers, payload }) =>
        headers.action == "register" && payload.principal.root == principal.root
    ).headers.root;
};
const deleted = async (r, n, scene) => {
  const { principal } = (await r.store("core.session").aggregate(sessionOf(n).root)).state;
  const reply = await r.request("delete.scene.core", {
    payload: { scene: { root: scene } },
    context: { session: sessionOf(n), network, principal },
    claims,
  });
  assert.equal(reply.statusCode, 202, reply.error?.message);
  await r.settled();
};

// Plays every notice that waits, one after another, and every queued task.
const caughtUp = async (r) => {
  for (const name of names) {
    const view = r.view(name);
    while (view.notices.length || view.tasks().length) {
      for (const notice of view.notices.splice(0))
        assert.equal((await view.play(notice)).statusCode, 204);
      while (view.tasks().length) await view.deliver();
    }
  }
};

// One scene of one session, and its notices: `[register, delete]` once the
// scene is deleted.
const oneScene = async ({ gone = true } = {}) => {
  const r = await start();
  await started(r, 0);
  const scene = await founded(r, 0);
  if (gone) await deleted(r, 0, scene);
  return { r, scene, view: r.view("scenes"), notices: r.view("scenes").notices.splice(0) };
};
// Holds a play between reading its root and writing its row. Answers what
// lets the write go, and the play.
const heldAtWrite = async (view, notice) => {
  let go;
  const reached = new Promise((there) => {
    view.before.write = () => (there(), new Promise((let_) => (go = let_)));
  });
  const play = view.play(notice);
  await reached;
  view.before.write = undefined;
  return { land: () => (go(), play), play };
};

test("a notice played twice leaves a row with what it held and who it is shown to the first time", async () => {
  const { r, view, notices } = await oneScene({ gone: false });

  assert.equal((await view.play(notices[0])).statusCode, 204);
  const once = view.rows();
  assert.equal((await view.play(notices[0])).statusCode, 204);

  assert.equal(once.length, 1);
  assert.deepEqual(
    view.rows().map(({ headers, body }) => [headers.id, headers.groups, body]),
    once.map(({ headers, body }) => [headers.id, headers.groups, body])
  );
  assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
  await caughtUp(r);
  await agreed(r);
});

test("a scene's deletion played before its registration, and its registration played late: no row either way", async () => {
  const { r, view, notices } = await oneScene();
  const [register, remove] = notices;

  assert.equal((await view.play(remove)).statusCode, 204);
  assert.deepEqual(view.rows(), []);
  assert.equal((await view.play(register)).statusCode, 204);
  assert.deepEqual(view.rows(), []);
  // And once more, long after.
  assert.equal((await view.play(register)).statusCode, 204);

  assert.deepEqual(view.rows(), []);
  await caughtUp(r);
  await agreed(r);
});

test("a session ended before its start is played: its row is written all the same, as a replay writes it", async () => {
  const r = await start();
  await started(r, 0);
  await ended(r, 0);
  const view = r.view("sessions");

  await caughtUp(r);

  assert.deepEqual(
    view.rows().map(({ headers, body }) => [headers.id, headers.context.root, body]),
    [[sessionOf(0).root, sessionOf(0).root, { device: device(0) }]]
  );
  await agreed(r);
});

test("a play that fails before it writes leaves no row, and the notice sent again writes it", async () => {
  const { r, scene, view, notices } = await oneScene({ gone: false });
  view.before.aggregate = () => {
    throw new Error("The store did not answer.");
  };

  const failed = await view.play(notices[0]);
  view.before.aggregate = undefined;

  assert.notEqual(failed.statusCode, 204);
  assert.deepEqual(view.rows(), []);
  assert.equal((await view.play(notices[0])).statusCode, 204);
  assert.deepEqual(
    view.rows().map(({ headers }) => headers.id),
    [scene]
  );
  await caughtUp(r);
  await agreed(r);
});

test("a play whose answer is lost after its row is written is played again: the row holds the same and is shown to the same", async () => {
  // One scene that is kept, for a write, and one that is deleted, for a
  // removal.
  const kept = await oneScene({ gone: false });
  const { r, view, notices } = await oneScene();

  assert.equal((await kept.view.play(kept.notices[0])).statusCode, 204);
  const written = kept.view.rows();
  // Pub/Sub never hears the 204 and sends the notice again.
  assert.equal((await kept.view.play(kept.notices[0])).statusCode, 204);
  assert.deepEqual(differences(kept.view.rows(), written), []);

  // And for a removal: the row is gone, and gone again.
  for (const notice of [notices[0], notices[1], notices[1]])
    assert.equal((await view.play(notice)).statusCode, 204);
  assert.deepEqual(view.rows(), []);
  await caughtUp(r);
  await agreed(r);
});

test("each row is fed by one root: a view's rows are named by the roots of the store it replays, one each", async () => {
  const r = await start();
  const scenes = [];
  for (const n of [0, 1, 2]) {
    await started(r, n);
    scenes.push(await founded(r, n));
  }
  await deleted(r, 1, scenes[1]);
  await caughtUp(r);

  assert.deepEqual(
    r.view("sessions").rows().map(({ headers }) => headers.id).sort(),
    [0, 1, 2].map((n) => sessionOf(n).root)
  );
  assert.deepEqual(
    r.view("scenes").rows().map(({ headers }) => headers.id).sort(),
    [scenes[0], scenes[2]].sort()
  );
  await agreed(r);
});

test("a view that lost every row, and one that lost some, is whole again after a replay", async () => {
  const r = await start();
  const scenes = [];
  for (const n of [0, 1, 2, 3]) {
    await started(r, n);
    scenes.push(await founded(r, n));
  }
  await deleted(r, 2, scenes[2]);
  await caughtUp(r);
  await agreed(r);

  r.view("sessions").lose();
  r.view("scenes").lose([scenes[0]]);
  assert.notDeepEqual(await off(r), []);
  for (const name of names) assert.equal((await r.view(name).replay()).statusCode, 204);
  await caughtUp(r);

  await agreed(r);
});

test("a replay that fails part way has not queued every root, and run again it queues them all: the view is whole", async () => {
  const r = await start();
  for (const n of [0, 1, 2, 3]) await started(r, n);
  const view = r.view("sessions");
  view.notices.splice(0);
  let queued = 0;
  view.before.queue = () => {
    if (++queued == 3) throw new Error("The queue did not answer.");
  };

  const failed = await view.replay();
  view.before.queue = undefined;

  assert.notEqual(failed.statusCode, 204);
  // How many it had queued by then is the model's to say, not Pub/Sub's or
  // the deployed replay's, which hands on a hundred roots at a time.
  assert.ok(view.tasks().length < 4);
  assert.equal((await view.replay()).statusCode, 204);
  // Delivered last first, the second replay's work before the first's.
  while (view.tasks().length) await view.deliver(view.tasks().length - 1);
  await agreed(r);
});

test("a restart keeps the events and loses what was being played: the notices sent again, or a replay, leave the views whole", async () => {
  const before = await start();
  const scenes = [];
  for (const n of [0, 1]) {
    await started(before, n);
    scenes.push(await founded(before, n));
  }
  await deleted(before, 0, scenes[0]);
  const waiting = Object.fromEntries(
    names.map((name) => [name, [...before.view(name).notices]])
  );
  // One play was between its read and its write when everything stopped.
  await heldAtWrite(before.view("scenes"), waiting.scenes[0]);

  const r = await start();
  r.restore(before.committedState());
  for (const name of names)
    for (const notice of waiting[name])
      assert.equal((await r.view(name).play(notice)).statusCode, 204);
  await agreed(r);

  const again = await start();
  again.restore(before.committedState());
  for (const name of names) await again.view(name).replay();
  await caughtUp(again);
  await agreed(again);
});

// A scene's registration is played, and stalls between reading the scene
// and writing its row. The scene is deleted and the deletion is played: no
// row. The stalled write then lands, and changes nothing: it was worked out
// from the scene at a lower event number than the removal, and the view
// store keeps a removed row's number.
test(
  "a scene's registration read before its deletion and written after it: the deleted scene has no row",
  async () => {
    const { r, view, notices } = await oneScene({ gone: false });
    const { land } = await heldAtWrite(view, notices[0]);
    await deleted(r, 0, (await view.rebuilt())[0].headers.id);
    assert.equal((await view.play(view.notices.pop())).statusCode, 204);
    assert.deepEqual(view.rows(), []);

    assert.equal((await land()).statusCode, 204);

    assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
  }
);

// The same with a replay, where the stall is not a slow run: a replay
// leaves each row's write on a queue, so the write always lands some time
// after the read it was worked out from.
test(
  "a replay reads a scene, the scene is deleted and its deletion played, and the replay's queued write lands: the deleted scene has no row",
  async () => {
    const { r, scene, view, notices } = await oneScene({ gone: false });
    assert.equal((await view.play(notices[0])).statusCode, 204);
    await view.replay();
    await view.deliver();
    assert.deepEqual(view.tasks(), [{ kind: "write", root: scene }]);
    await deleted(r, 0, scene);
    assert.equal((await view.play(view.notices.pop())).statusCode, 204);
    assert.deepEqual(view.rows(), []);

    await view.deliver();

    assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
  }
);

// A replay and the plays of notices, at once. The replay has queued the
// scene to be played and nothing has delivered it. The scene's registration
// is played, the scene is deleted and its deletion played. The replay's play
// is delivered last: it reads the deleted scene and queues a removal, which
// finds no row and leaves none.
test("a replay queues a scene, the scene's registration and deletion are played, and the replay's play and write are delivered last: the deleted scene has no row", async () => {
  const { r, scene, view, notices } = await oneScene({ gone: false });
  assert.equal((await view.replay()).statusCode, 204);
  assert.deepEqual(view.tasks(), [{ kind: "play", root: scene }]);

  assert.equal((await view.play(notices[0])).statusCode, 204);
  assert.equal(view.rows().length, 1);
  await deleted(r, 0, scene);
  assert.equal((await view.play(view.notices.pop())).statusCode, 204);
  assert.deepEqual(view.rows(), []);

  assert.equal((await view.deliver()).statusCode, 204);
  assert.deepEqual(view.tasks(), [{ kind: "write", root: scene }]);
  await view.deliver();

  assert.deepEqual(view.rows(), []);
  await caughtUp(r);
  await agreed(r);
});

// The other way round: the replay has read the registered scene and queued
// its write before anything is played. The registration's notice is played
// and writes the row first. The replay's write of the same event then lands
// on it, and the notice comes once more after that. One row, as a clean
// replay gives, whichever of them the view store took.
test("a replay's write and a notice's write of the same event land in either order, and the notice comes again: the row is the one a clean replay gives", async () => {
  for (const replayFirst of [true, false]) {
    const { r, scene, view, notices } = await oneScene({ gone: false });
    assert.equal((await view.replay()).statusCode, 204);
    assert.equal((await view.deliver()).statusCode, 204);
    assert.deepEqual(view.tasks(), [{ kind: "write", root: scene }]);

    if (replayFirst) await view.deliver();
    assert.equal((await view.play(notices[0])).statusCode, 204);
    if (!replayFirst) await view.deliver();
    assert.equal((await view.play(notices[0])).statusCode, 204);

    assert.equal(view.rows().length, 1);
    assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
    await caughtUp(r);
    await agreed(r);
  }
});

// Two replays at once. The first reads the scene while it is registered and
// queues its write. The scene is deleted, and no notice of it is played. The
// second replay reads the deleted scene and queues its removal. Whichever
// replay's write is delivered last, the scene has no row: the first read an
// earlier event, and no generation makes up for that.
test("two replays overlap, one that read a scene before its deletion and one after, and their writes land in either order: the deleted scene has no row", async () => {
  for (const firstLast of [true, false]) {
    const { r, scene, view, notices } = await oneScene({ gone: false });
    assert.equal((await view.play(notices[0])).statusCode, 204);
    assert.equal(view.rows().length, 1);

    assert.equal((await view.replay()).statusCode, 204);
    assert.equal((await view.deliver()).statusCode, 204);
    await deleted(r, 0, scene);
    view.notices.splice(0);
    assert.equal((await view.replay()).statusCode, 204);
    assert.equal((await view.deliver(1)).statusCode, 204);
    // The first replay's write, then the second's removal.
    assert.deepEqual(view.tasks(), [
      { kind: "write", root: scene },
      { kind: "write", root: scene },
    ]);

    await view.deliver(firstLast ? 1 : 0);
    await view.deliver();

    assert.deepEqual(view.rows(), []);
    await caughtUp(r);
    await agreed(r);
  }
});

// Two replays of the same events, after the view lost its rows: each queues
// the same root at the same event, and each has its own generation. Their
// plays and writes are delivered in every order, and the row is back once.
test("two replays of the same events overlap after the view lost its rows, their tasks delivered in every order: each row is back, as a clean replay gives", async () => {
  // Of two plays and then two writes, which is delivered first.
  for (const [play, write] of [
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1],
  ]) {
    const { r, scene, view, notices } = await oneScene({ gone: false });
    assert.equal((await view.play(notices[0])).statusCode, 204);
    view.lose();
    assert.deepEqual(view.rows(), []);
    // The notice again does not bring it back: the row took that event.
    assert.equal((await view.play(notices[0])).statusCode, 204);
    assert.deepEqual(view.rows(), []);

    assert.equal((await view.replay()).statusCode, 204);
    assert.equal((await view.replay()).statusCode, 204);
    assert.deepEqual(view.tasks(), [
      { kind: "play", root: scene },
      { kind: "play", root: scene },
    ]);
    assert.equal((await view.deliver(play)).statusCode, 204);
    assert.equal((await view.deliver()).statusCode, 204);
    await view.deliver(write);
    await view.deliver();

    assert.equal(view.rows().length, 1);
    assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
    await caughtUp(r);
    await agreed(r);
  }
});

// Sessions start, found scenes, delete some of them and end, while the seed
// decides when each notice is played, which plays fail and are sent again,
// which are sent twice, when a replay starts and fails part way, and when
// each thing a replay queued is delivered. A play is two steps, its read and
// its write, and the seed puts other work between them.
//
// `overlap` says whether two plays of one root may be between their read and
// their write at once. Pub/Sub and the queue allow it.
const churn = async (random, { overlap, sessions = 4, replays = 2 }) => {
  const r = await start();
  const pick = (list) => list[Math.floor(random() * list.length)];
  const views = names.map((name) => r.view(name));

  // What each session still has to do, in its own order.
  const todo = Array.from({ length: sessions }, (_, n) => {
    let scene;
    return [
      () => started(r, n),
      async () => (scene = await founded(r, n)),
      ...(random() < 0.6 ? [() => deleted(r, n, scene)] : []),
      ...(random() < 0.4 ? [() => ended(r, n)] : []),
    ];
  });

  // Plays that have read and wait to write.
  const parked = [];
  const acked = [];
  let arrive;
  for (const view of views)
    view.before.write = (work) =>
      new Promise((go, fail) => arrive({ view, root: work.root, go, fail }));
  const busy = (view, root) =>
    parked.some((play) => play.view == view && play.root == root) ||
    view.tasks().some((task) => task.kind == "write" && task.root == root);
  const playable = (view) =>
    view.notices
      .map((notice, index) => ({ notice, index }))
      .filter(({ notice }) => overlap || !busy(view, notice.root));
  const deliverable = (view) =>
    view
      .tasks()
      .map((task, index) => ({ task, index }))
      .filter(
        ({ task }) => overlap || task.kind == "write" || !busy(view, task.root)
      );

  const left = { fail: 4, lost: 4, again: 4, replay: replays * views.length };
  const moves = {
    act: {
      when: () => todo.some((steps) => steps.length),
      run: () => pick(todo.filter((steps) => steps.length)).shift()(),
    },
    play: {
      when: () => views.some((view) => playable(view).length),
      run: async () => {
        const view = pick(views.filter((each) => playable(each).length));
        const { notice, index } = pick(playable(view));
        view.notices.splice(index, 1);
        const reached = new Promise((there) => (arrive = there));
        const done = view.play(notice);
        const at = await Promise.race([done.then(() => undefined), reached]);
        if (at) parked.push({ ...at, notice, done });
        else {
          assert.equal((await done).statusCode, 204);
          acked.push({ view, notice });
        }
      },
    },
    land: {
      when: () => parked.length,
      run: async () => {
        const play = parked.splice(Math.floor(random() * parked.length), 1)[0];
        play.go();
        assert.equal((await play.done).statusCode, 204);
        // The answer is lost on its way to Pub/Sub now and then, and the
        // notice comes again though its row is written.
        if (left.lost && random() < 0.25) {
          left.lost--;
          play.view.notices.push(play.notice);
        } else acked.push(play);
      },
    },
    fail: {
      when: () => parked.length && left.fail,
      run: async () => {
        left.fail--;
        const play = parked.splice(Math.floor(random() * parked.length), 1)[0];
        play.fail(new Error("The view store did not answer."));
        assert.notEqual((await play.done).statusCode, 204);
        play.view.notices.push(play.notice);
      },
    },
    again: {
      when: () => acked.length && left.again,
      run: async () => {
        left.again--;
        const { view, notice } = pick(acked);
        view.notices.push(notice);
      },
    },
    replay: {
      when: () => left.replay,
      run: async () => {
        left.replay--;
        const view = pick(views);
        // Half of the replays fail before every root is queued.
        const stop = random() < 0.5 ? 1 + Math.floor(random() * 3) : 0;
        let queued = 0;
        view.before.queue = ({ kind }) => {
          if (kind == "play" && ++queued == stop)
            throw new Error("The queue did not answer.");
        };
        const { statusCode } = await view.replay();
        view.before.queue = undefined;
        if (stop && queued >= stop) assert.notEqual(statusCode, 204);
        else assert.equal(statusCode, 204);
      },
    },
    deliver: {
      when: () => views.some((view) => deliverable(view).length),
      run: async () => {
        const view = pick(views.filter((each) => deliverable(each).length));
        const { task, index } = pick(deliverable(view));
        const answer = await view.deliver(index);
        if (task.kind == "play") assert.equal(answer.statusCode, 204);
      },
    },
  };

  for (let turns = 0; ; turns++) {
    assert.ok(turns < 5000, "the run did not end");
    const open = Object.values(moves).filter(({ when }) => when());
    // Nothing is left to do, play, land or deliver: the rest only repeats.
    if (!["act", "play", "land", "deliver"].some((name) => moves[name].when()))
      break;
    await pick(open).run();
  }
  for (const view of views) {
    view.before.write = undefined;
    assert.deepEqual([view.notices, view.tasks()], [[], []]);
  }
  assert.ok(acked.length >= sessions, "nothing was played");
  return r;
};

race("sessions start, found scenes, delete them and end while notices are played twice, late, out of order and again after failing, and replays start, fail and run again, with one play of a root at a time: each view holds what a clean replay gives", async (random) => {
  await agreed(await churn(random, { overlap: false }));
});

// With plays of one root overlapping, the sessions view still ends whole: a
// session's row holds what its start said, which nothing changes, so a play
// that read early writes what a play that read late would.
race("the same with plays of one root overlapping: the sessions view holds what a clean replay gives", async (random) => {
  const r = await churn(random, { overlap: true });
  const view = r.view("sessions");
  assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
});

// So does the scenes view, where a play that read a scene before its
// deletion can write after it: the view store takes nothing earlier than
// the removal. Before it kept each row's mark, seed 71 left a deleted scene
// its row, and eleven of seeds 1 to 500 did (STRESS_SEEDS=500).
test(
  "the same with plays of one root overlapping: the scenes view holds what a clean replay gives",
  async () => {
    const found = [];
    for (const seed of process.env.STRESS_SEED ? SEEDS : [71, ...SEEDS]) {
      const r = await churn(prng(seed), { overlap: true });
      const view = r.view("scenes");
      for (const difference of differences(view.rows(), await view.rebuilt()))
        found.push(`seed ${seed}: ${difference.split(":")[0]}`);
    }
    assert.deepEqual(found, []);
  }
);

// Six replays of each view in a run, in place of two, so that replays
// overlap each other as well as the plays of notices: each has its own
// generation, and their plays and writes are delivered in the seed's order.
race("the same with plays of one root overlapping and many replays overlapping each other: each view holds what a clean replay gives", async (random) => {
  await agreed(await churn(random, { overlap: true, replays: 6 }));
});

// A row says which requests it came from, newest first. A session's row is
// written when its start is played and never again, so it names the
// requests up to then, and a replay names the later ones too.
test(
  "a session's row is traced to the requests a clean replay traces it to",
  { todo: "a row's trace stops at the last event that is played: views/RISKS.md" },
  async () => {
    const r = await start();
    await started(r, 0);
    await caughtUp(r);
    await founded(r, 0);
    await caughtUp(r);

    const view = r.view("sessions");
    assert.deepEqual(traces(view.rows(), await view.rebuilt()), []);
  }
);

// Who is shown a scene's row: whoever the real `principal.groups` fact puts
// in one of the row's groups. The group's changes are the ones of
// stress_invariants.test.mjs, their roles held and delivered late and out of
// order, while the scene's notice is played before, between and after them.
const group = "some-group-root";
const person = (name) => ({ root: `some-${name}-root`, service: "core", network });
const as = (name) => ({
  session: { root: "some-session-root", service: "core", network },
  network,
  principal: person(name),
});
const shown = async (r, name) => {
  const { response } = await groupsOf({
    context: { principal: person(name) },
    aggregateFn: (root) => r.store("core.principal").aggregate(root),
  });
  return r
    .view("scenes")
    .rows()
    .filter(({ headers }) =>
      headers.groups.some((held) =>
        response.some(
          (mine) =>
            mine.root == held.root &&
            mine.service == held.service &&
            mine.network == held.network
        )
      )
    )
    .map(({ headers }) => headers.id);
};

race("people are added to a scene's group and put out of it, their roles delivered late and out of order, while the scene is played: the row is shown to exactly those the group's last record of them gives a role", async (random) => {
  const r = await start();
  const made = await r.request("change-principals.group.core", {
    root: group,
    options: {
      operation: "set",
      network,
      principals: [
        { ...person("a"), roles: ["GroupMember", "GroupAdmin"] },
        { ...person("c"), roles: ["GroupMember"] },
      ],
    },
  });
  assert.equal(made.statusCode, 202);
  await r.settled();
  const held = { root: group, service: "core", network };
  // Seeded, so that no command takes the scene up: only the view is played.
  await r.store("core.scene").seed([
    {
      root: "some-scene-root",
      action: "register",
      payload: { subject: { root: "some-node-root", domain: "node", service: "system", network }, group: held },
      groupsAdded: [held],
    },
  ]);
  const view = r.view("scenes");
  const notice = { root: "some-scene-root", action: "register", domain: "scene", service: "core" };
  const played = async () => assert.equal((await view.play(notice)).statusCode, 204);
  const turn = () => new Promise(setImmediate);

  r.holdSteps(({ step }) => step == "principal-roles");
  const changes = [
    () => ["add", "c", ["GroupAdmin"]],
    () => ["remove", "c", undefined],
    () => ["add", "d", ["GroupMember"]],
    () => ["remove", "d", undefined],
    () => ["add", "c", ["GroupMember"]],
  ];
  const replies = [];
  let open = 0;
  for (let round = 0; round < 12; round++) {
    for (let sent = 0; sent < 3; sent++) {
      const [operation, name, roles] = changes[Math.floor(random() * changes.length)]();
      open++;
      replies.push(
        r
          .request(`${operation}-principals.group.core`, {
            root: group,
            payload: { principals: [{ ...person(name), ...(roles && { roles }) }] },
            context: as("a"),
          })
          .finally(() => open--)
      );
    }
    for (let turns = Math.floor(random() * 6); turns > 0; turns--) await turn();
    if (random() < 0.5) await played();
    if (random() < 0.5)
      await r.deliverSteps((waiting) =>
        shuffled(random)(waiting).slice(0, Math.ceil(random() * waiting.length))
      );
  }
  while (open) {
    await r.deliverSteps(shuffled(random));
    await turn();
  }
  for (const { statusCode } of await Promise.all(replies))
    assert.ok([202, 204, 412].includes(statusCode), `a change was answered ${statusCode}`);
  assert.deepEqual(
    (await r.settled()).map(({ statusCode }) => statusCode).filter((status) => status != 204),
    [],
    "a notice was refused"
  );
  await played();

  const last = (name) =>
    r
      .store("core.group")
      .events()
      .filter(
        ({ headers, payload }) =>
          headers.action == "set-principal-roles" &&
          payload.principal.root == person(name).root
      )
      .at(-1)?.payload.roles || [];
  for (const name of ["a", "c", "d", "e"])
    assert.deepEqual(
      await shown(r, name),
      last(name).length ? ["some-scene-root"] : [],
      `what ${name} is shown`
    );
  assert.deepEqual(await shown(r, "a"), ["some-scene-root"]);
  assert.deepEqual(differences(view.rows(), await view.rebuilt()), []);
});

test("replay with chunkSize and overlapping live notices converges to rebuilt state", async () => {
  const r = await start();
  for (let i = 0; i < 6; i++) await started(r, i);
  await caughtUp(r);

  const view = r.view("sessions");
  view.lose();
  assert.equal((await view.replay({ chunkSize: 2 })).statusCode, 204);

  // Interleave a new session notice mid-replay.
  await started(r, 6);
  for (const notice of view.notices.splice(0))
    assert.equal((await view.play(notice)).statusCode, 204);

  while (view.tasks().length) await view.deliver();
  await agreed(r);
});
