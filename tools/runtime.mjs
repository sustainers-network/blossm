// Runs commands and their event stores in one process, for tests of what
// happens when two runs of the same work overlap.
//
// Real: each command's main.js, @blossm/command-post for a request,
// @blossm/command-event for a saved event's notice and its inline run, and
// each store's POST, step, exact-event and aggregate handlers with the
// store's own handlers.js. A command reaches a store or another command by a
// call to that real handler, with the body it would send.
//
// Modelled: the database (one list of committed events and one count per
// root for each store, where a transaction works on a copy that is dropped
// when it throws), the unique columns of the Postgres events table, a
// store's search for the roots whose state holds a value, the notice a store
// publishes for a committed event, the queue a command leaves a write for
// (written at once), the time a step's write takes to reach its store (none,
// or as long as a test holds it), and tokens.
//
// Facts, when `facts` names any. Real: each fact's main.js, reading
// aggregates from the stores above and other facts by a call to their real
// main.js. Modelled: the fact's server, which hands main.js the root, query
// and context it was asked with, and refuses a context without one of the
// fact's `contexts` as the real one does. A fact that is not named answers
// nothing.
//
// Views, when `views` names any. Real: each projection's handlers.js,
// @blossm/projection-play for a notice and for a replayed root,
// @blossm/projection-replay for a replay, each event store's aggregate, and
// @blossm/view-store-mutations for what a write and a removal send a view
// store. Modelled, each further from what is deployed than the rest here:
// - The projection's main function, which is a file of the CLI's template
//   and not a package. Here it does what that file does with an answer of
//   `id`, `update`, `del` and `context`, and throws on any other key, so it
//   cannot quietly do less than the real one. It pushes no update to a
//   channel.
// - The view store's table: one row per id, a field set whole at its path.
//   No schema, so no field is dropped or cast, and no lock: a write is one
//   step here, as the lock on a row's id makes it one step in PostgreSQL.
//   Beside the rows it keeps, as the stores do in `view_marks`, the greatest
//   mark each id has taken from each root: the number of the root's last
//   event, then the generation of the play, 0 for a notice's and a replay's
//   own for a replayed root's. A mutation is taken only when its mark is
//   greater, by the stores' own `accepts`, and none is taken without a
//   mark. A removal leaves what is kept, and so does a row that is lost. A
//   replay's generation is a count the table keeps, one higher each time.
// - Pub/Sub: a notice for a view is kept in that view's `notices` until a
//   test plays it. Nothing delivers, repeats or retries one by itself.
// - Cloud Tasks: what a replay queues, each root to play and then each
//   write, is kept in `tasks` until a test delivers it, in the order the
//   test picks. Nothing retries a task that fails. A replay queues its roots
//   one after another here, and a hundred at a time when deployed, so how
//   many are queued when one fails is not what a deployed replay leaves.
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";

import commandPost from "@blossm/command-post";
import commandEvent, { run } from "@blossm/command-event";
import storePost from "@blossm/event-store-post";
import commitStep, { read as readStep } from "@blossm/event-store-commit-step";
import getEvent from "@blossm/event-store-get-event";
import aggregate from "@blossm/event-store-aggregate";
import createEvent from "@blossm/create-event";
import eventRules from "@blossm/merge-cli-template/src/event_rules.js";
import play from "@blossm/projection-play";
import replay from "@blossm/projection-replay";
import { write, remove, plan, accepts } from "@blossm/view-store-mutations";
import { forbidden, preconditionFailed, resourceNotFound } from "@blossm/errors";

const REPO = fileURLToPath(new URL("..", import.meta.url));

// Each procedure is its own process when deployed and reads its own
// environment. Here they share one, so what a procedure reads from
// process.env is what was set for the call it is running in.
const scope = new AsyncLocalStorage();
process.env = new Proxy(process.env, {
  get: (env, name) => {
    const own = scope.getStore();
    return own && name in own ? own[name] : env[name];
  },
});

// A handler called as its server would call it: the body goes in and comes
// out as JSON, and a thrown error is the caller's to catch.
const call = async (env, handler, req) => {
  const reply = { statusCode: 200 };
  const res = {
    set: () => res,
    status: (statusCode) => ((reply.statusCode = statusCode), res),
    send: (body) => {
      if (body != undefined) reply.body = JSON.parse(JSON.stringify(body));
    },
    sendStatus: (statusCode) => {
      reply.statusCode = statusCode;
    },
  };
  await scope.run(env, () => handler(JSON.parse(JSON.stringify(req)), res));
  return reply;
};

// Holds whoever arrives until `count` have, then lets them all go on. Used to
// make two runs both finish their reads before either writes. An arrival
// that is never joined fails, so a test can't pass without the overlap.
export const rendezvous = (count, { only = () => true } = {}) => {
  const waiting = [];
  let arrived = 0;
  return async (detail) => {
    if (arrived >= count || !only(detail)) return;
    arrived++;
    if (arrived == count) return waiting.forEach(({ go }) => go());
    await new Promise((go, fail) => {
      const timer = setTimeout(
        () => fail(new Error(`Only ${arrived} of ${count} runs got here.`)),
        2000
      );
      waiting.push({ go: () => (clearTimeout(timer), go()) });
    });
  };
};

const load = (dir) => ({
  config: parse(fs.readFileSync(path.join(REPO, dir, "blossm.yaml"), "utf8")),
  module: (file) =>
    import(pathToFileURL(path.join(REPO, dir, file))).then((m) => m.default),
});

const matches = (event, query) =>
  Object.entries(query).every(
    ([field, value]) =>
      field.split(".").reduce((part, key) => part?.[key], event) === value
  );

// `stores` and `commands` are directories of the repository. `standIns` are
// commands that are not run for real, each a function from the body it is
// sent to the body it answers, keyed like `access.session.core`.
// `views` are pairs of directories, `{ projection, store }`. `facts` are
// directories.
export default async ({
  network,
  stores,
  commands,
  standIns = {},
  views = [],
  facts = [],
}) => {
  const storeOf = {};
  const commandOf = Object.fromEntries(
    Object.entries(standIns).map(([id, answer]) => [
      id,
      {
        rules: [],
        post: async (body) => ({ statusCode: 200, body: answer(body) }),
      },
    ])
  );
  const viewOf = {};
  const notices = [];
  // Steps on their way to a store, kept here while `holds` says so: work
  // done for an event can stall between two of its writes, so the writes of
  // one event's work can reach a store after those of a later event's. Each
  // is kept under the event it is for, and let go with every other step for
  // that event.
  const held = [];
  const delivered = new Set();
  let holds;

  // The notice a store publishes for an event, pushed to every command with
  // a rule for its topic. Nothing waits for it, as nothing does for Pub/Sub.
  const notify = (event) => {
    const { root, action, domain, service } = event.headers;
    for (const view of Object.values(viewOf))
      if (view.listensTo({ action, domain, service }))
        view.notices.push({ root, action, domain, service });
    return toCommands(event);
  };
  const toCommands = (event) =>
    Object.values(commandOf)
      .filter(({ rules }) => rules.some(({ id }) => id == event.headers.topic))
      .map((command) => {
        const sent = command.notice(event);
        notices.push(sent);
        return sent;
      });

  for (const dir of stores) {
    const { config, module } = load(dir);
    const handlers = await module("handlers.js");
    const env = {
      DOMAIN: config.domain,
      SERVICE: config.service,
      NETWORK: network,
      // Not "local", so that the handlers publish what they commit.
      NODE_ENV: "runtime",
    };
    let committed = [];
    let counts = new Map();
    let unpublished = [];
    let seeding = false;
    let last = Promise.resolve();
    // What a test sets to hold a run at a point: before a write transaction
    // opens, or before a read. Each is given what is being written or read.
    const before = {};
    const at = (point, detail) => before[point]?.(detail);

    const findEventsFn = async ({ query }) => {
      await at("find", query);
      return committed.filter((event) => matches(event, query));
    };

    // One transaction at a time, on a copy. Postgres makes a second writer
    // of a root wait for the first; this makes every writer of the store wait.
    const createTransactionFn = async (fn) => {
      await at("transaction");
      const attempt = last.then(async () => {
        const transaction = {
          events: [...committed],
          counts: new Map(counts),
        };
        const result = await fn(transaction);
        unpublished.push(...transaction.events.slice(committed.length));
        ({ events: committed, counts } = transaction);
        return result;
      });
      last = attempt.catch(() => {});
      return attempt;
    };

    const adapter = {
      findEventsFn,
      createTransactionFn,
      normalizeTransactionFn: (tx) => tx,
      reserveRootCountsFn: async ({ root, amount, transaction }) => {
        const value = (transaction.counts.get(root) || 0) + amount;
        transaction.counts.set(root, value);
        return { root, value };
      },
      // As the Postgres adapter's: an action the store has no handler for is
      // refused, and so is a second event with a unique column's value.
      saveEventsFn: async ({ events, transaction }) => {
        for (const event of events) {
          if (!handlers[event.headers.action])
            throw new Error(`No handler for ${event.headers.action}.`);
          const { root, number, nonce, idempotency } = event.headers;
          if (
            transaction.events.some(
              ({ hash, headers }) =>
                hash == event.hash ||
                headers.nonce == nonce ||
                headers.idempotency == idempotency ||
                (headers.root == root && headers.number == number)
            )
          )
            throw preconditionFailed.message("Duplicates.");
          transaction.events.push(event);
        }
      },
      idempotencyConflictCheckFn: async (idempotency) =>
        (await findEventsFn({ query: { "headers.idempotency": idempotency } }))
          .length > 0,
      // Called by a handler once its write is committed.
      publishPendingFn: async () => {
        const events = unpublished;
        unpublished = [];
        if (!seeding) events.forEach(notify);
      },
    };

    const post = storePost(adapter);
    const step = commitStep(adapter);
    const read = readStep(adapter);
    const exact = getEvent(adapter);
    const state = aggregate({
      findOneSnapshotFn: async () => undefined,
      eventStreamFn: async ({ query, fn }) => {
        await at("aggregate", query);
        committed
          .filter((event) => event.headers.root == query["headers.root"])
          .forEach(fn);
      },
      handlers,
    });

    storeOf[`${config.service}.${config.domain}`] = {
      before,
      events: () => committed,
      // What is committed, as a copy, and a store made to hold a copy again.
      committedState: () => structuredClone({ committed, counts }),
      restore: (state) => ({ committed, counts } = structuredClone(state)),
      // Writes events straight to the store, as a test's starting point, and
      // sends no notice of them. Answers them as stored.
      seed: async (events) => {
        seeding = true;
        const { body } = await call(env, post, {
          body: {
            returnEvents: true,
            eventData: events.map((event) => ({
              event: createEvent({
                domain: env.DOMAIN,
                service: env.SERVICE,
                network: env.NETWORK,
                ...event,
              }),
            })),
          },
        });
        seeding = false;
        return body.events;
      },
      add: (body) => call(env, post, { body }),
      commitStep: (body) => call(env, step, { body }),
      readStep: (query) => call(env, read, { query }),
      event: ({ hash, root, number }) =>
        call(env, exact, {
          params: { ...(hash && { hash }) },
          query: { ...(!hash && { root, number }) },
        }),
      aggregate: (root) => scope.run(env, () => state(root)),
      // Writes events as `seed` does, and publishes them.
      write: (events) =>
        call(env, post, {
          body: {
            returnEvents: true,
            eventData: events.map((event) => ({
              event: createEvent({
                domain: env.DOMAIN,
                service: env.SERVICE,
                network: env.NETWORK,
                ...event,
              }),
            })),
          },
        }).then(({ body }) => body.events),
      // Every root whose state holds each pair's value at its key, as the
      // store's query answers: it finds roots by their events and keeps
      // those whose state matches.
      query: (pairs) =>
        scope.run(env, async () =>
          (
            await Promise.all(
              [...new Set(committed.map(({ headers }) => headers.root))].map(
                (root) => state(root)
              )
            )
          ).filter((found) =>
            pairs.every(
              ({ key, value }) =>
                key.split(".").reduce((part, name) => part?.[name], found.state) ===
                value
            )
          )
        ),
    };
  }

  const store = ({ domain, service }) => storeOf[`${service}.${domain}`];

  // How a procedure reads an aggregate: its own domain's unless it names
  // another.
  const aggregateFnOf =
    (own) =>
    () =>
    async (root, { notFoundThrows = true, ...where } = {}) => {
      const found = await store({ ...own, ...where }).aggregate(root);
      if (!found && notFoundThrows)
        throw resourceNotFound.message("This root wasn't found.");
      return (
        found &&
        JSON.parse(
          JSON.stringify({
            lastEventNumber: found.headers.lastEventNumber,
            state: found.state,
            root: found.headers.root,
            service: found.headers.service,
            network: found.headers.network,
            groups: found.groups,
          })
        )
      );
    };

  // How a procedure asks a fact, with its own context unless it sends one.
  const factOf = {};
  const readFactFn =
    ({ context } = {}) =>
    async ({ name, domain, service, root, query, context: sent = context }) =>
      factOf[`${name}.${domain}.${service}`]?.({ root, query, context: sent });

  for (const dir of facts) {
    const { config, module } = load(dir);
    const { name, domain, service } = config;
    const mainFn = await module("main.js");
    factOf[`${name}.${domain}.${service}`] = (asked) =>
      call(
        { NAME: name, DOMAIN: domain, SERVICE: service, NETWORK: network },
        async ({ root, query = {}, context }, res) => {
          if ((config.contexts || []).some((name) => !context?.[name]))
            throw forbidden.message("This context is forbidden.");
          const { response } = await mainFn({
            query,
            ...(root && { root }),
            ...(context && { context }),
            aggregateFn: aggregateFnOf({ domain, service })(),
            readFactFn: readFactFn({ context }),
          });
          res.status(200).send(response);
        },
        asked
      );
  }

  for (const dir of commands) {
    const { config, module } = load(dir);
    const { name, domain, service } = config;
    const id = `${name}.${domain}.${service}`;
    const env = {
      NAME: name,
      DOMAIN: domain,
      SERVICE: service,
      NETWORK: network,
      PROCEDURE: "command",
      OPERATION_HASH: id,
      NODE_ENV: "local",
    };
    const rules = eventRules(config.events);

    // How a command reaches stores and other commands, as the functions its
    // deployed service is given do.
    const functions = {
      aggregateFn: aggregateFnOf({ domain, service }),
      commandFn:
        ({ path, idempotency, context, claims, txId, callerHmac }) =>
        ({
          name,
          domain,
          service: to = service,
          payload = {},
          options,
          root,
          context: sentContext = context,
          claims: sentClaims = claims,
        }) =>
          commandOf[`${name}.${domain}.${to}`].post({
            payload,
            ...(options && { options }),
            headers: { issued: new Date().toISOString(), idempotency },
            tx: { ...(callerHmac && { callerHmac }), id: txId, path },
            root,
            context: sentContext,
            claims: sentClaims,
          }),
      addFn: ({ domain, service, claims, eventData, tx, ...asked }) =>
        store({ domain, service }).add({
          eventData,
          returnOutcomes: asked.returnOutcomes,
          returnEvents: asked.returnEvents,
          tx: { ...tx, claims },
        }),
      eventFn: async (reference) =>
        (await store(reference).event(reference)).body,
      readStepFn: async ({ domain, service, ...step }) =>
        (await store({ domain, service }).readStep(step)).body.events,
      commitStepFn: async ({ domain, service, context, claims, ...step }) => {
        let landed = () => {};
        if (holds?.(step) && !delivered.has(step.operation))
          await new Promise((go) =>
            held.push({
              operation: step.operation,
              go,
              done: new Promise((done) => (landed = done)),
            })
          );
        try {
          return (
            await store({ domain, service }).commitStep({
              ...step,
              tx: { ...step.tx, claims },
            })
          ).body;
        } finally {
          landed();
        }
      },
      queryAggregatesFn:
        () =>
        async ({ domain, service: to = service, queryPairs }) =>
          JSON.parse(
            JSON.stringify(
              (await store({ domain, service: to }).query(queryPairs)).map(
                ({ headers, state }) => ({
                  root: headers.root,
                  service: headers.service,
                  network: headers.network,
                  state,
                })
              )
            )
          ),
      readFactFn,
      streamFactFn: () => async () => undefined,
      countFn: () => async () => undefined,
    };

    const mainFn = await module("main.js");
    const runEventFn = rules.length
      ? run({ mainFn, rules, ...functions })
      : undefined;
    const post = commandPost({
      mainFn,
      ...(config.contexts && { contexts: config.contexts }),
      ...functions,
      ...(runEventFn && { runEventFn }),
    });
    const route =
      runEventFn &&
      commandEvent({ rules, eventFn: functions.eventFn, runFn: runEventFn });

    commandOf[id] = {
      rules,
      post: (body) => call(env, post, { body }),
      // A saved event's notice, as Pub/Sub pushes it. Answers the status the
      // route answered, or the error it refused the notice with.
      notice: ({
        hash,
        headers: { topic, root, action, domain, service, network },
      }) =>
        call(env, route, {
          params: { rule: topic },
          body: {
            message: {
              data: Buffer.from(
                JSON.stringify({ hash, root, action, domain, service, network })
              ).toString("base64"),
            },
          },
        }).then(
          ({ statusCode }) => ({ statusCode }),
          (error) => ({ statusCode: error.statusCode, error })
        ),
    };
  }

  const same = (a, b) => JSON.stringify(a) == JSON.stringify(b);
  const reach = (doc, path) =>
    path.split(".").reduce((part, key) => part?.[key], doc);

  for (const { projection: projectionDir, store: storeDir } of views) {
    const { config, module } = load(projectionDir);
    const { config: kept } = load(storeDir);
    const handlers = await module("handlers.js");
    const env = {
      NAME: config.name,
      ...(config.context && { CONTEXT: config.context }),
      NETWORK: network,
      CORE_NETWORK: network,
    };
    const before = {};
    const tasks = [];
    let rows = new Map();

    // The table. `plan` is the stores' own reading of a write, and
    // `accepts` their rule for a mark. A mark is taken with the mutation,
    // whether or not the mutation then meets a row.
    const table = (held, marks = new Map()) => {
      let replays = 0;
      const taken = (id, { key, number, generation }) => {
        const kept = marks.get(id) || {};
        if (!accepts(kept[key], { number, generation })) return false;
        marks.set(id, { ...kept, [key]: { number, generation } });
        return true;
      };
      return {
      generationFn: async () => ++replays,
      writeFn: async ({ query, data, mark }) => {
        const { update, upsert } = plan({ query, data });
        const { $set = {}, $setOnInsert = {}, ...others } = update;
        if (Object.keys(others).length || Object.keys(query).length != 1)
          throw new Error("This model of a view store only sets fields by id.");
        const id = query["headers.id"];
        if (!taken(id, mark)) return null;
        const found = held.get(id);
        if (!found && !upsert) return null;
        const doc = structuredClone(found || { headers: { id } });
        for (const [path, value] of Object.entries({
          ...(!found && $setOnInsert),
          ...$set,
        })) {
          const keys = path.split(".");
          const last = keys.pop();
          keys.reduce((part, key) => (part[key] ??= {}), doc)[last] =
            structuredClone(value);
        }
        held.set(id, doc);
        return structuredClone(doc);
      },
      removeFn: async (query, { mark }) => {
        if (!taken(query["headers.id"], mark)) return { deletedCount: 0 };
        let deletedCount = 0;
        for (const [id, doc] of held)
          if (
            Object.entries(query).every(([path, value]) =>
              same(reach(doc, path), value)
            )
          )
            deletedCount += held.delete(id);
        return { deletedCount };
      },
      };
    };

    // What the projection's main function does with a handler's answer.
    // `send` is how a write or a removal reaches the view store.
    const mainFn =
      (send) =>
      async ({ aggregate, generation, push }) => {
        const { domain, service, root, network, lastEventNumber } =
          aggregate.headers;
        const handler = handlers[service]?.[domain];
        if (!handler) return;
        const { id, update, del, context, ...more } = await handler({
          state: aggregate.state,
          id: root,
          // A handler is given the state and never the action played.
          readFactFn: async () => undefined,
        });
        if (Object.keys(more).length)
          throw new Error(
            `This model of a projection does not cover ${Object.keys(more)}.`
          );
        const within = env.CONTEXT && (context || aggregate.context?.[env.CONTEXT]);
        if ((env.CONTEXT && !within) || !id) return;
        const sent = within && {
          [env.CONTEXT]: {
            root: within.root,
            service: within.service,
            network: within.network,
          },
        };
        await send({
          id,
          root,
          del: !!del,
          push,
          // What the template sends with each write and removal: the root
          // that was played, the number of its last event and the
          // generation of the play.
          mark: {
            network,
            service,
            domain,
            root,
            number: lastEventNumber,
            generation,
          },
          body: {
            update,
            ...(sent && { context: sent }),
            ...(aggregate.groups && { groups: aggregate.groups }),
            ...(aggregate.txIds && {
              trace: { domain, service, txIds: aggregate.txIds },
            }),
          },
        });
      };

    // A view store over a table: `mutate` is a write or a removal as the
    // view store's handlers pass it on, and `generationFn` what it gives a
    // replay.
    const apply = (held) => {
      const { writeFn, removeFn, generationFn } = table(held);
      const put = write({ writeFn, formatFn: ({ body }) => body });
      const take = remove({ removeFn });
      return {
        generationFn,
        mutate: ({ id, del, mark, body }) =>
          scope.run(env, () =>
            del
              ? take({ id, context: body.context, mark })
              : put({ id, body: { ...body, mark } })
          ),
      };
    };

    // A root's state as its store holds it now, as the projection asks.
    const reads = (hooked) => async ({ root, domain, service, notFoundThrows = true }) => {
      if (hooked) await before.aggregate?.({ root, domain, service });
      const found = await store({ domain, service }).aggregate(root);
      if (!found && notFoundThrows)
        throw resourceNotFound.message("This root wasn't found.");
      return found && JSON.parse(JSON.stringify(found));
    };

    const queue = async (task) => {
      await before.queue?.(task);
      tasks.push(task);
    };
    // A play pushed by Pub/Sub writes before it answers. One with no action,
    // which a replay queues, leaves its write to the queue and answers.
    const live = apply(rows);
    const send = async (work) => {
      if (!work.push)
        return queue({
          kind: "write",
          root: work.root,
          run: () => live.mutate(work),
        });
      await before.write?.(work);
      await live.mutate(work);
    };
    const played = play({ mainFn: mainFn(send), aggregateFn: reads(true) });
    const answer = (req) =>
      call(env, played, req).then(
        ({ statusCode }) => ({ statusCode }),
        (error) => ({ statusCode: error.statusCode, error })
      );
    const stores = config.replay || config.events;
    const replayed = replay({
      replayStores: stores,
      rootStreamFn: async ({ fn, domain, service, after, limit, order }) => {
        let roots = [
          ...new Set(
            store({ domain, service })
              .events()
              .map(({ headers }) => headers.root)
          ),
        ];
        if (order === "asc" || after !== undefined || limit !== undefined) {
          roots.sort();
        }
        if (after !== undefined) {
          roots = roots.filter((root) => root > after);
        }
        if (limit !== undefined) {
          roots = roots.slice(0, limit);
        }
        for (const root of roots) await fn({ root });
      },
      // One for each replay, from the view store, before any root is read.
      generationFn: live.generationFn,
      enqueueReplayFn: ({ generation, storeIndex, after, chunkSize }) =>
        queue({
          kind: "replay",
          root: `${storeIndex}:${after ?? ""}`,
          run: () =>
            call(env, replayed, {
              body: { generation, storeIndex, after, chunkSize },
            }),
        }),
      playFn: ({ root, domain, service, generation }) =>
        queue({
          kind: "play",
          root,
          run: () => answer({ body: { root, domain, service, generation } }),
        }),
    });

    viewOf[config.name] = {
      before,
      // Notices not played yet, each `{ root, action, domain, service }`.
      notices: [],
      listensTo: ({ action, domain, service }) =>
        config.events.some(
          (events) =>
            events.domain == domain &&
            events.service == service &&
            events.actions.includes(action)
        ),
      // Who a row is for, as the view store's blossm.yaml says.
      grouped: !!kept.group,
      // A notice as Pub/Sub pushes it. Answers the play's status.
      play: (notice) =>
        answer({
          body: {
            message: {
              data: Buffer.from(JSON.stringify(notice)).toString("base64"),
            },
          },
        }),
      // A replay: every root of the stores it replays is queued to be
      // played (or chunked via continuation tasks when supported). Answers the
      // replay's status.
      replay: (body = {}) =>
        call(env, replayed, { body }).then(
          ({ statusCode }) => ({ statusCode }),
          (error) => ({ statusCode: error.statusCode, error })
        ),
      // What a replay has queued and nobody has delivered: `{ kind, root }`.
      tasks: () => tasks.map(({ kind, root }) => ({ kind, root })),
      // Runs the queued task at `index` and answers what it answered.
      deliver: (index = 0) => tasks.splice(index, 1)[0].run(),
      rows: () => structuredClone([...rows.values()]),
      // A view store that lost these rows, or every row.
      lose: (ids) =>
        (ids || [...rows.keys()]).forEach((id) => rows.delete(id)),
      // What a view is to hold: the rows an empty view store has once every
      // root of the replayed stores is played once, one after another, each
      // write landing before the next root is read.
      rebuilt: async () => {
        const clean = new Map();
        const empty = apply(clean);
        const once = play({
          mainFn: mainFn(empty.mutate),
          aggregateFn: reads(false),
        });
        const generation = await empty.generationFn();
        for (const { domain, service } of stores)
          for (const root of new Set(
            store({ domain, service })
              .events()
              .map(({ headers }) => headers.root)
          ))
            await call(env, once, {
              body: { root, domain, service, generation },
            });
        return structuredClone([...clean.values()]);
      },
    };
  }

  return {
    // A store by its service and domain, as `core.scene`.
    store: (name) => storeOf[name],
    // A view by its name, as `scenes`.
    view: (name) => viewOf[name],
    // A request to a command. Answers its status and body, or the error.
    // `callerHmac` is the caller's name, as a gateway passes it on, and
    // `token` the token the request came with, for a command that reads it.
    request: (
      id,
      {
        payload = {},
        root,
        context,
        claims,
        idempotency,
        options: sent,
        callerHmac,
        token,
      } = {}
    ) =>
      commandOf[id]
        .post({
          payload,
          ...(root && { root }),
          headers: { issued: new Date().toISOString(), idempotency },
          context,
          claims,
          options: sent,
          ...(token !== undefined && { token }),
          ...(callerHmac && { tx: { callerHmac } }),
        })
        .catch((error) => ({ statusCode: error.statusCode, error })),
    // A request to a fact, as `valid.key.system`, with the context a gateway
    // read from the caller's token. Answers its status and body, or the error.
    fact: (id, { root, query, context } = {}) =>
      factOf[id]({ root, query, context }).catch((error) => ({
        statusCode: error.statusCode,
        error,
      })),
    notify,
    // From here on a step that `which` answers for waits on its way to its
    // store until it is delivered, and so does whatever asked for it.
    holdSteps: (which) => (holds = which),
    // How many events have steps waiting.
    stepsWaiting: () => new Set(held.map(({ operation }) => operation)).size,
    // Delivers the steps that wait, for the events `choose` answers and in
    // its order, each written before the next is let go, and leaves the rest
    // waiting. A step for a delivered event no longer waits. Answers how
    // many events it delivered for.
    deliverSteps: async (choose = (operations) => operations) => {
      const chosen = choose([...new Set(held.map(({ operation }) => operation))]);
      for (const operation of chosen) {
        delivered.add(operation);
        const mine = held.filter((step) => step.operation == operation);
        mine.forEach((step) => held.splice(held.indexOf(step), 1));
        mine.forEach(({ go }) => go());
        await Promise.all(mine.map(({ done }) => done));
      }
      return chosen.length;
    },
    // Everything every store has committed, and a runtime made to hold it
    // again: a restart keeps what was committed and nothing that was running.
    committedState: () =>
      Object.fromEntries(
        Object.entries(storeOf).map(([name, s]) => [name, s.committedState()])
      ),
    restore: (state) =>
      Object.entries(state).forEach(([name, held]) => storeOf[name].restore(held)),
    // Every notice sent so far, once each has been answered, and the notices
    // those runs caused.
    settled: async () => {
      for (let seen = 0; seen < notices.length; ) {
        seen = notices.length;
        await Promise.all(notices);
      }
      return Promise.all(notices);
    },
  };
};
