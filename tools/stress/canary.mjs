// A bounded run of real requests against a deployed network, to show there
// what the local stress tests show of the handlers: nothing accepted is
// lost, nothing is done twice, nobody is let in who should not be, and
// nothing answers 5xx or not at all. It sends no mail.
//
// Usage: node tools/stress/canary.mjs --confirm <network> --out <directory>
//          [--network <domain>] [--rate <per second>] [--total <requests>]
//          [--in-flight <requests>]
//        node tools/stress/canary.mjs --dry [--rate ..] [--total ..]
//
// The requests are offered on a fixed timetable: request i is due at i/rate
// seconds, whenever the ones before it are answered, and its latency is
// counted from when it was due. See tools/stress/README.md.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { actor, begin, tokenHeader } from "../e2e/actor.mjs";
import { registerNode, start } from "../e2e/sign_in.mjs";

// What no flag raises: requests in one run, setup, polls and cleanup
// included; requests offered per second; requests waiting for an answer;
// minutes the timetable may span.
export const HARD = { total: 5000, rate: 20, inFlight: 50, minutes: 60 };
// Accounts a run registers. An address gets five registrations in 15
// minutes, so a run leaves two for anything else from the same address.
const ACCOUNTS = 3;
// Nodes a run registers at most, each with a principal, a scene and a group.
const NODES = 20;
// How long a write may take to show in a view or in a principal's roles, and
// how long a read that did not show it waits before it is asked again.
const VISIBLE_WITHIN = 30000;
const ASK_AGAIN_AFTER = 2000;
// How many unexpected 5xx answers, or requests with no answer, stop a run.
const BURST = 3;
// Journeys in progress at one moment. Their steps take turns, so two steps
// of one journey are this many offers apart, which is the time a view has to
// show a write before it is first read.
// ponytail: a fixed 10, so at 20 a second a view gets half a second and is
// mostly read again. Scale it with the rate if a faster profile is built on
// this.
const TOGETHER = 10;

// The requests a run may send, each with the payload keys it must have. A
// request that is not here, or has other keys, is refused before it is sent.
// Nothing here sends mail or a text: `session.save` only with a username and
// a password, never an email.
export const ALLOWED = {
  "POST c.session.core/start": "device",
  "POST c.session.core/save": "password,username",
  "POST c.session.core/terminate": "",
  "POST c.account.core/register": "password,username",
  "POST c.node.system/register": "network",
  "POST c.group.core/add-principals": "principals",
  "POST c.group.core/remove-principals": "principals",
  "POST c.scene.core/delete": "scene",
  "GET f.session.core/terminated": "",
  "GET f.principal.core/roles": "",
  "GET f/public-key": "",
  "GET v.session/sessions": "",
  "GET v/scenes": "",
};

// How a step ended, when not as it should: `kind` is the gate it counts
// against. The message is written here and never holds what was sent or
// answered.
class Outcome extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}
const fail = (kind, message) => {
  throw new Outcome(kind, message);
};

// The route a request is for, or a refusal when the run may not send it.
export const route = (network, url, { method, body }) => {
  const { hostname, pathname } = new URL(url);
  const name = `${method} ${hostname.slice(0, -network.length - 1)}${pathname}`;
  const keys = body
    ? Object.keys(JSON.parse(body).payload || {})
        .sort()
        .join()
    : "";
  if (!hostname.endsWith(`.${network}`) || ALLOWED[name] !== keys)
    fail("refused", `not a request this run may send: ${name}`);
  return name;
};

// The settings of a run, or a refusal for one over a ceiling.
export const caps = ({ total = 300, rate = 1, inFlight = 10 } = {}) => {
  for (const [name, value, most] of [
    ["total", total, HARD.total],
    ["rate", rate, HARD.rate],
    ["in-flight", inFlight, HARD.inFlight],
  ]) {
    if (!(value > 0) || (name != "rate" && !Number.isInteger(value)))
      throw new Error(`--${name} must be a number above 0`);
    if (value > most)
      throw new Error(
        `--${name} ${value} is over the ceiling of ${most}, which no flag raises`
      );
  }
  if (total / rate > HARD.minutes * 60)
    throw new Error(
      `${total} requests at ${rate} a second take over ${HARD.minutes} minutes, the ceiling`
    );
  return { total, rate, inFlight };
};

// What every journey asks of an answer. An answer the address's own limit
// gave is the mix's mistake, and one that let in what should be refused is
// counted as that, whatever else the step would call it.
const reasonOf = (body) => {
  const reason = body?.info?.reason;
  return typeof reason == "string" && /^[a-z_-]{1,40}$/.test(reason)
    ? ` ${reason}`
    : "";
};
const expect = ({ status, body }, wanted, kind = "invariant") => {
  if (status == wanted) return body;
  fail(
    body?.info?.reason == "requests"
      ? "limit"
      : wanted >= 400 && status < 300
        ? "unauthorized"
        : kind,
    `expected ${wanted}, got ${status}${reasonOf(body)}`
  );
};
const check = (condition, message, kind = "invariant") =>
  condition || fail(kind, message);

// The steps journeys share. Each sends one request.
const open = async (w, who) => {
  const { receipt } = await start(w, who);
  w.made.sessions++;
  check(
    who.context()?.session.root == receipt.session.root,
    "the token names another session than the receipt"
  );
};
const end = async (w, who) => {
  expect(await who.command("session.core", "terminate"), 202);
  check(!who.token(), "the access cookie was not removed");
};
const live = async (w, who) =>
  check(
    expect(await who.fact("session.core", "terminated"), 200, "lost") === false,
    "a session just started is said to be terminated",
    "lost"
  );
// A view is filled after the write, so a read that does not show it yet is
// `pending`: the step is asked again until it shows or its time is up.
const row = async (w, who) => {
  const { content } = expect(await who.view("session", "sessions"), 200);
  check(content.length <= 1, "one session has two rows", "duplicate");
  check(content.length == 1, "the session is not in its view", "pending");
  check(
    content[0].headers.id == who.context().session.root,
    "the row is of another session than the token's"
  );
};
const sees = async (w, who, scene, wanted) => {
  const rows = expect(await who.view(undefined, "scenes"), 200).content.filter(
    ({ headers }) => headers.id == scene.root
  );
  check(rows.length <= 1, "one scene has two rows", "duplicate");
  check(
    rows.length == Number(wanted),
    wanted ? "the scene is not in the view" : "the scene is still in the view",
    "pending"
  );
};
const holds = async (w, who, id, root, kind = "pending") =>
  check(
    expect(await who.fact("principal.core", "roles"), 200).some(
      (role) => role.id == id && role.subject.root == root
    ),
    `the role ${id} is not held`,
    kind
  );
// Registers a node in the session `who` has, or the same node once more. The
// scene it makes is kept on the list of what to delete.
const node = async (w, who, role) => {
  const receipt = await registerNode(w, who, {
    as: `stress-${w.tag}-${w.id}-${role}`,
    again: true,
  });
  if (!w.scenes.has(receipt.scene.root)) w.made.nodes++;
  w.scenes.set(receipt.scene.root, { who, scene: receipt.scene });
  return receipt;
};
const remove = async (w, who, scene) => {
  expect(await who.command("scene.core", "delete", { scene }), 202);
  w.scenes.delete(scene.root);
};
const membership = (m, command, roles) =>
  m.owner.command(
    "group.core",
    command,
    { principals: [{ ...m.guest_.principal, ...(roles && { roles }) }] },
    { root: m.home.group.root }
  );
const signIn = (w, who, password = w.account.password) =>
  who.command("session.core", "save", {
    username: w.account.username,
    password,
  });

// Each journey is the steps one person takes, in order, one request each. A
// step is given the journey's world `w` and its own notes `m`.
export const JOURNEYS = {
  // Not in the mix: run first, once for each account the sign-ins use.
  prepare: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    [
      "register",
      async (w, m) => {
        const { username, password } = w.account;
        const { receipt, context } = expect(
          await m.me.command("account.core", "register", { username, password }),
          202
        );
        w.made.accounts++;
        check(
          context.account?.root == receipt.account.root,
          "the context names another account than the receipt"
        );
        Object.assign(w.account, {
          root: receipt.account.root,
          principal: receipt.principal.root,
        });
      },
    ],
    [
      "register again",
      async (w, m) => {
        const { username, password } = w.account;
        const { receipt } = expect(
          await m.me.command("account.core", "register", { username, password }),
          202
        );
        check(
          receipt.account.root == w.account.root &&
            receipt.principal.root == w.account.principal,
          "asking again made another account",
          "duplicate"
        );
      },
    ],
    ["roles", (w, m) => holds(w, m.me, "AccountAdmin", w.account.root, "lost")],
    ["terminate", (w, m) => end(w, m.me)],
  ],
  // Not in the mix: run last, once for each account. One wrong password for
  // a username, of the five the address gets in 15 minutes.
  wrong: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    [
      "wrong password",
      async (w, m) => {
        check(w.account.root, "its account was not registered", "blocked");
        const { info } = expect(
          await signIn(w, m.me, randomBytes(18).toString("base64url")),
          400
        );
        check(info?.reason == "credentials", "refused for another reason");
        check(!m.me.context().account, "a refusal signed the session in");
      },
    ],
    ["terminate", (w, m) => end(w, m.me)],
  ],
  lifecycle: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["terminated", (w, m) => live(w, m.me)],
    ["sessions view", (w, m) => row(w, m.me)],
    [
      "terminate",
      async (w, m) => {
        m.old = { ...m.me.state.cookies };
        await end(w, m.me);
      },
    ],
    [
      "old token",
      async (w, m) =>
        expect(
          await m.me.fact("session.core", "terminated", {
            auth: { cookies: m.old },
          }),
          401
        ),
    ],
  ],
  signin: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    [
      "password",
      async (w, m) => {
        check(w.account.root, "its account was not registered", "blocked");
        const { receipt, context } = expect(await signIn(w, m.me), 202, "lost");
        check(
          receipt.account.root == w.account.root &&
            context.account?.root == w.account.root &&
            m.me.context().account?.root == w.account.root,
          "signed in to another account than the one registered",
          "lost"
        );
      },
    ],
    ["roles", (w, m) => holds(w, m.me, "AccountAdmin", w.account.root, "lost")],
    ["terminate", (w, m) => end(w, m.me)],
  ],
  reads: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["terminated", (w, m) => live(w, m.me)],
    ["sessions view", (w, m) => row(w, m.me)],
    [
      "roles with no principal",
      async (w, m) => expect(await m.me.fact("principal.core", "roles"), 403),
    ],
    [
      "no token",
      async (w, m) =>
        expect(
          await m.me.fact("session.core", "terminated", { auth: { none: true } }),
          401
        ),
    ],
    [
      "public key",
      async (w, m) => {
        const { key } = expect(
          await m.me.fact(undefined, "public-key", {
            query: { version: tokenHeader(m.me.token()).kid },
            auth: { none: true },
          }),
          200
        );
        check(key, "no key came back");
      },
    ],
    ["terminate", (w, m) => end(w, m.me)],
  ],
  // An owner lets a guest into their scene's group and puts them out again.
  churn: [
    ["owner start", (w, m) => open(w, (m.owner = w.actor("owner")))],
    ["owner node", async (w, m) => (m.home = await node(w, m.owner, "owner"))],
    ["guest start", (w, m) => open(w, (m.guest = w.actor("guest")))],
    ["guest node", async (w, m) => (m.guest_ = await node(w, m.guest, "guest"))],
    ["owner roles", (w, m) => holds(w, m.owner, "GroupAdmin", m.home.group.root)],
    ["add", async (w, m) => expect(await membership(m, "add-principals", ["GroupMember"]), 202)],
    ["guest sees", (w, m) => sees(w, m.guest, m.home.scene, true)],
    ["remove", async (w, m) => expect(await membership(m, "remove-principals"), 202)],
    ["guest sees no more", (w, m) => sees(w, m.guest, m.home.scene, false)],
    ["guest roles", (w, m) => holds(w, m.guest, "GroupAdmin", m.guest_.group.root)],
    ["guest deletes scene", (w, m) => remove(w, m.guest, m.guest_.scene)],
    [
      "guest add refused",
      async (w, m) =>
        expect(
          await m.guest.command(
            "group.core",
            "add-principals",
            { principals: [{ ...m.guest_.principal, roles: ["GroupAdmin"] }] },
            { root: m.home.group.root }
          ),
          403
        ),
    ],
    ["owner deletes scene", (w, m) => remove(w, m.owner, m.home.scene)],
    ["owner terminate", (w, m) => end(w, m.owner)],
    ["guest terminate", (w, m) => end(w, m.guest)],
  ],
  node: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["register", async (w, m) => (m.home = await node(w, m.me, "me"))],
    [
      "register again",
      async (w, m) => {
        const again = await node(w, m.me, "me");
        check(
          ["node", "scene", "group"].every(
            (part) => again[part].root == m.home[part].root
          ),
          "asking again made another node",
          "duplicate"
        );
      },
    ],
    ["roles", (w, m) => holds(w, m.me, "GroupAdmin", m.home.group.root)],
    ["scenes view", (w, m) => sees(w, m.me, m.home.scene, true)],
    ["delete scene", (w, m) => remove(w, m.me, m.home.scene)],
    ["scenes view after", (w, m) => sees(w, m.me, m.home.scene, false)],
    ["terminate", (w, m) => end(w, m.me)],
  ],
};

// The share of journey starts each kind gets, and the nodes one registers.
export const MIX = { lifecycle: 35, signin: 25, reads: 20, churn: 15, node: 5 };
const NODES_OF = { churn: 2, node: 1 };

// Instances a few at a time, their steps taking turns: the instance whose
// turn each offer is.
const interleave = (instances, width) => {
  const turns = [];
  const queue = instances.map((instance) => ({
    instance,
    left: JOURNEYS[instance.journey].length,
  }));
  const active = queue.splice(0, width);
  while (active.length)
    for (let at = 0; at < active.length; ) {
      turns.push(active[at].instance);
      if (--active[at].left) at++;
      else if (queue.length) active[at++] = queue.shift();
      else active.splice(at, 1);
    }
  return turns;
};

// The journeys of a run and whose turn each offer is. A tenth of the total,
// and never under 40 requests, is kept back for reading again what did not
// show at first and for cleaning up. The rest is filled in the mix's
// proportions, each kind spread evenly, until the next journey does not fit.
export const plan = (asked) => {
  const { total, rate, inFlight } = caps(asked);
  const reserve = Math.max(40, Math.ceil(total / 10));
  const fixed = ["prepare", "wrong"].map((journey) =>
    Array.from({ length: ACCOUNTS }, (_, n) => ({ journey, n }))
  );
  let room =
    total - reserve - fixed.flat().reduce((sum, i) => sum + JOURNEYS[i.journey].length, 0);
  if (room < 0)
    throw new Error(`--total ${total} is too small for a run: at least ${total - room}`);

  const weights = { ...MIX };
  const credit = Object.fromEntries(Object.keys(MIX).map((name) => [name, 0]));
  const counts = { ...credit };
  const mixed = [];
  for (let nodes = 0; Object.keys(weights).length; ) {
    for (const name in weights) credit[name] += weights[name];
    const next = Object.keys(weights).reduce((a, b) => (credit[b] > credit[a] ? b : a));
    // A kind that would register more nodes than a run may is left out from
    // there on.
    if (nodes + (NODES_OF[next] || 0) > NODES) {
      delete weights[next];
      continue;
    }
    if (JOURNEYS[next].length > room) break;
    room -= JOURNEYS[next].length;
    nodes += NODES_OF[next] || 0;
    credit[next] -= Object.values(weights).reduce((a, b) => a + b, 0);
    mixed.push({ journey: next, n: counts[next]++ });
  }
  const instances = [...fixed[0], ...mixed, ...fixed[1]];
  const turns = [
    ...interleave(fixed[0], ACCOUNTS),
    ...interleave([...mixed, ...fixed[1]], TOGETHER),
  ];
  return { total, rate, inFlight, reserve, instances, turns };
};

const spread = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p) =>
    sorted.length
      ? Math.round(sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)])
      : null;
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99), max: at(100) };
};

const GATES = {
  invariant: "invariant violations",
  lost: "lost accepted operations",
  duplicate: "duplicate logical effects",
  unauthorized: "unauthorized successes",
  "5xx": "unexpected 5xx",
  timeout: "requests with no answer",
  limit: "limit refusals the mix caused",
  refused: "requests the run refused to send",
};

// Runs the plan against `network` and answers the report and the samples.
// `now` and `sleep` are the clock, in milliseconds, for a test to give.
export const run = async ({
  network,
  tag,
  fetchFn = fetch,
  timeout = 30000,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ...asked
}) => {
  const { total, rate, inFlight, reserve, instances: planned, turns } = plan(asked);
  const samples = [];
  const counts = Object.fromEntries(Object.keys(GATES).map((kind) => [kind, 0]));
  const made = { accounts: 0, sessions: 0, nodes: 0 };
  const accounts = Array.from({ length: ACCOUNTS }, (_, n) => ({
    username: `stress-${tag}-${n}`,
    password: randomBytes(18).toString("base64url"),
  }));
  let calls = 0;
  // Requests sent and not yet answered, and the most there were.
  let flying = 0;
  let high = 0;
  let abort;
  const t0 = now();
  const startedAt = new Date().toISOString();
  const loop = monitorEventLoopDelay({ resolution: 10 });
  loop.enable();

  const instances = planned.map(({ journey, n }) => {
    const instance = {
      journey,
      n,
      steps: JOURNEYS[journey],
      cursor: 0,
      notes: {},
      actors: [],
      tail: Promise.resolve(),
    };
    // Every request of the instance goes through here: it is checked against
    // the list and the run's ceiling, counted, and timed on the step's sample.
    const guarded = async (url, init) => {
      const sample = instance.sample;
      sample.route = route(network, url, init);
      if (calls >= total) fail("refused", "the run's ceiling of requests is reached");
      calls++;
      high = Math.max(high, ++flying);
      const sent = now();
      sample.started = Math.round(sent - t0);
      try {
        const response = await fetchFn(url, init);
        sample.status = response.status;
        sample.headers = Math.round(now() - sent);
        return response;
      } catch (error) {
        sample.unanswered = error.name == "TimeoutError" ? "timeout" : "no connection";
        throw error;
      } finally {
        flying--;
      }
    };
    instance.world = {
      expect,
      check,
      tag,
      made,
      id: `${journey}${n}`,
      account: accounts[n % ACCOUNTS],
      scenes: new Map(),
      actor: (role) => {
        const who = actor(`${journey}${n}-${role}`, { network, fetchFn: guarded, timeout });
        instance.actors.push(who);
        return who;
      },
    };
    return instance;
  });
  const byPlan = new Map(planned.map((p, at) => [p, instances[at]]));

  // One step, one sample. Answers how it ended.
  const exec = async (instance, [name, fn], phase, due) => {
    const sample = {
      n: samples.length,
      phase,
      journey: instance.journey,
      instance: instance.n,
      step: name,
      planned: Math.round(due - t0),
    };
    samples.push(sample);
    instance.sample = sample;
    let kind = "ok";
    let detail;
    try {
      await fn(instance.world, instance.notes);
    } catch (error) {
      const known = error instanceof Outcome;
      kind = known ? error.kind : "invariant";
      detail = known ? error.message : `the step failed with a ${error.name}`;
      // An answer whose body never came whole.
      if (error.name == "TimeoutError") sample.unanswered ||= "timeout";
    }
    const ended = now();
    if (sample.unanswered) [kind, detail] = ["timeout", sample.unanswered];
    else if (sample.status >= 500) [kind, detail] = ["5xx", `answered ${sample.status}`];
    if (kind == "pending") {
      instance.since ??= ended;
      if (ended - instance.since >= VISIBLE_WITHIN)
        [kind, detail] = ["lost", `after ${VISIBLE_WITHIN / 1000} seconds: ${detail}`];
    }
    sample.latency = Math.round(ended - due);
    if (sample.started != undefined)
      sample.service = Math.round(ended - t0 - sample.started);
    sample.outcome = kind;
    if (detail) sample.detail = detail;
    return kind;
  };

  // The next step of an instance. A step that is pending is taken again at
  // the instance's next turn. Any other failure ends the instance: what
  // follows in a journey builds on each step.
  const turn = async (instance, phase, due) => {
    // Once a run is stopped, a turn that waited behind its journey's last
    // answer is not taken.
    if (abort || instance.broken || instance.cursor >= instance.steps.length) return;
    const kind = await exec(instance, instance.steps[instance.cursor], phase, due);
    if (kind == "pending") return;
    instance.since = undefined;
    if (kind == "ok") return void instance.cursor++;
    instance.broken = true;
    if (kind in counts) counts[kind]++;
    abort ||=
      kind == "limit"
        ? "a limit of the address was reached, which the mix must not cause"
        : kind == "refused"
          ? "a request was refused before it was sent"
          : counts["5xx"] >= BURST
            ? `${BURST} unexpected 5xx answers`
            : counts.timeout >= BURST
              ? `${BURST} requests with no answer`
              : undefined;
  };

  // The load: each offer is sent when it is due, whatever is still out. Only
  // a journey's own last step holds its next one back.
  let offered = 0;
  const lateness = [];
  for (const [index, entry] of turns.entries()) {
    const due = t0 + (index * 1000) / rate;
    await sleep(Math.max(0, due - now()));
    if (abort) break;
    if (flying >= inFlight) {
      abort = `${flying} requests were waiting for an answer, the limit`;
      break;
    }
    const instance = byPlan.get(entry);
    offered++;
    lateness.push(now() - due);
    instance.tail = instance.tail.then(() => turn(instance, "load", due));
  }
  await Promise.all(instances.map((instance) => instance.tail));
  const loadEnded = now();

  // What is left to clean up, in requests: cleaning up comes before reading
  // again when the run's ceiling is near.
  const owed = () =>
    instances.reduce(
      (sum, { world, actors }) =>
        sum + world.scenes.size + actors.filter((who) => who.token()).length,
      0
    );

  // Convergence: the steps a pending read pushed past the instance's turns.
  // Not after an abort: nothing more is asked of the network than cleaning up.
  let unverified = 0;
  if (!abort)
    for (const instance of instances)
      while (!instance.broken && instance.cursor < instance.steps.length) {
        if (total - calls <= owed()) {
          unverified++;
          break;
        }
        const before = instance.cursor;
        await turn(instance, "converge", now());
        if (instance.cursor == before && !instance.broken) await sleep(ASK_AGAIN_AFTER);
      }
  const unfinished = instances.filter(
    ({ cursor, steps }) => cursor < steps.length
  ).length;

  // Cleanup, after an abort too: each scene still there is deleted by the
  // session that made it, then each session still held is ended. Nothing is
  // tried twice. What fails is left and listed.
  const cleaned = { scenes: 0, sessions: 0 };
  const left = [];
  const tidy = async (instance, what, fn) => {
    const kind = await exec(instance, [`cleanup ${what}`, fn], "cleanup", now());
    if (kind == "ok") return void cleaned[`${what}s`]++;
    if (["5xx", "timeout", "refused"].includes(kind)) counts[kind]++;
    left.push(`${instance.world.id}: a ${what}, ${instance.sample.detail}`);
  };
  for (const instance of instances) {
    for (const { who, scene } of [...instance.world.scenes.values()])
      await tidy(instance, "scene", async () => {
        const { status } = await who.command("scene.core", "delete", { scene });
        check(status == 202 || status == 204, `answered ${status}`);
      });
    for (const who of instance.actors)
      if (who.token())
        await tidy(instance, "session", async () => {
          const { status } = await who.command("session.core", "terminate");
          check(status == 202, `answered ${status}`);
        });
  }
  loop.disable();

  const load = samples.filter(({ phase }) => phase == "load");
  const steps = {};
  for (const sample of load)
    (steps[`${sample.journey}: ${sample.step}`] ||= []).push(sample);
  const classes = {};
  for (const { status, started } of samples)
    if (started != undefined) {
      const name = status ? `${Math.floor(status / 100)}xx` : "no answer";
      classes[name] = (classes[name] || 0) + 1;
    }
  const seconds = (loadEnded - t0) / 1000;
  const sent = load.filter(({ started }) => started != undefined).length;
  // The monitor's delay is its own 10 milliseconds and what the loop added.
  const loopP99 = Math.max(0, loop.percentile(99) / 1e6 - 10);
  const latenessP95 = spread(lateness).p95;
  const gates = Object.fromEntries(
    Object.entries(GATES).map(([kind, name]) => [
      name,
      { count: counts[kind], pass: counts[kind] == 0 },
    ])
  );
  gates["ran to its end"] = {
    count: unfinished + unverified,
    pass: !abort && unfinished + unverified == 0,
  };
  const valid = loopP99 <= 20 && latenessP95 <= 1000 / rate;
  const report = {
    schema: 1,
    profile: "canary",
    runTag: tag,
    target: network,
    startedAt,
    endedAt: new Date().toISOString(),
    caps: { total, rate, inFlight, reserve, ceilings: HARD },
    passed: Object.values(gates).every(({ pass }) => pass),
    // A run whose own machine was late says nothing of the network.
    valid,
    runner: { eventLoopP99Ms: Math.round(loopP99), schedulerLatenessP95Ms: latenessP95 },
    abort: abort || null,
    gates,
    offered: { requests: turns.length, perSecond: rate },
    achieved: {
      offers: offered,
      requests: sent,
      perSecond: seconds ? Number((sent / seconds).toFixed(3)) : null,
      inFlightHigh: high,
      turnsNotSent: offered - sent,
    },
    requests: {
      total: calls,
      byPhase: Object.fromEntries(
        ["load", "converge", "cleanup"].map((phase) => [
          phase,
          samples.filter((s) => s.phase == phase && s.started != undefined).length,
        ])
      ),
      byStatus: classes,
    },
    // Milliseconds. `latency` is from when the request was due, `service`
    // from when it was sent.
    steps: Object.fromEntries(
      Object.entries(steps).map(([name, of]) => [
        name,
        {
          latency: spread(of.map((s) => s.latency)),
          service: spread(of.filter((s) => s.service != undefined).map((s) => s.service)),
        },
      ])
    ),
    journeys: Object.fromEntries(
      Object.keys(JOURNEYS).map((name) => [
        name,
        instances.filter(({ journey }) => journey == name).length,
      ])
    ),
    failures: samples
      .filter(({ outcome }) => !["ok", "pending"].includes(outcome))
      .slice(0, 50)
      .map(({ n, phase, journey, instance, step, status, outcome, detail }) => ({
        n, phase, journey, instance, step, status, outcome, detail,
      })),
    convergence: {
      readAgain: samples.filter(({ outcome }) => outcome == "pending").length,
      unverified,
      withinSeconds: VISIBLE_WITHIN / 1000,
    },
    // `unanswered` counts commands with no answer: what one of them made, if
    // anything, cannot be named or cleaned up.
    cleanup: {
      ...cleaned,
      left,
      unanswered: samples.filter((s) => s.unanswered && s.route.startsWith("POST")).length,
    },
    // What a run leaves for good: nothing removes these.
    residue: {
      ...made,
      names: `stress-${tag}-*`,
      note: "accounts, usernames, nodes with their principals and groups, sessions and their view rows, and every event stay",
    },
    missing: [
      "queue backlog and dead letters after a two-minute drain: the owner's metrics for the run's window",
      "Cloud Run, Cloud SQL, Pub/Sub and Cloud Tasks telemetry",
      "deployed revision and configuration",
      "time to response body apart from headers, and bytes",
    ],
  };
  return { report, samples };
};

export const markdown = (r) =>
  [
    `# Stress canary ${r.runTag}: ${r.passed && r.valid ? "passed" : r.passed ? "passed, but the runner was late: not valid" : "FAILED"}`,
    "",
    `Target ${r.target}, runner ${r.commit || "unknown"}${r.dirty ? " with uncommitted changes" : ""}.`,
    `From ${r.startedAt} to ${r.endedAt}.`,
    `Offered ${r.offered.requests} requests at ${r.offered.perSecond} a second, sent ${r.achieved.requests} at ${r.achieved.perSecond} a second, at most ${r.achieved.inFlightHigh} waiting at once. ${r.requests.total} requests in all, of a ceiling of ${r.caps.total}.`,
    r.abort ? `Stopped early: ${r.abort}.` : "Not stopped early.",
    "",
    "| Gate | Count | Result |",
    "| --- | --- | --- |",
    ...Object.entries(r.gates).map(
      ([name, { count, pass }]) => `| ${name} | ${count} | ${pass ? "pass" : "FAIL"} |`
    ),
    "",
    `Answers: ${Object.entries(r.requests.byStatus).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}.`,
    `Read again before showing: ${r.convergence.readAgain}. Left unverified: ${r.convergence.unverified}.`,
    "",
    "| Step | Count | p50 | p95 | p99 | max |",
    "| --- | --- | --- | --- | --- | --- |",
    ...Object.entries(r.steps).map(
      ([name, { latency: l }]) => `| ${name} | ${l.count} | ${l.p50} | ${l.p95} | ${l.p99} | ${l.max} |`
    ),
    "",
    "Milliseconds from when each request was due.",
    "",
    ...r.failures.map(
      (f) => `- ${f.outcome}: ${f.journey} ${f.instance}, ${f.step}: ${f.detail}`
    ),
    "",
    `Cleaned up: ${r.cleanup.scenes} scenes deleted, ${r.cleanup.sessions} sessions ended. Not cleaned: ${r.cleanup.left.join("; ") || "nothing"}. Commands with no answer, which may have made something that cannot be named: ${r.cleanup.unanswered}.`,
    `Left for good under ${r.residue.names}: ${r.residue.accounts} accounts, ${r.residue.nodes} nodes, ${r.residue.sessions} sessions. ${r.residue.note}.`,
    "",
    "Not measured here:",
    ...r.missing.map((line) => `- ${line}`),
    "",
  ].join("\n");

// What a run would do, with nothing sent.
export const describe = ({ total, rate, inFlight, reserve, instances, turns }) => {
  const cursor = new Map();
  const count = (journey) => instances.filter((i) => i.journey == journey).length;
  return [
    `${turns.length} requests offered at ${rate} a second, over ${Math.ceil(turns.length / rate)} seconds. At most ${inFlight} waiting at once.`,
    `${reserve} more kept for reading again and cleaning up: ${total} requests at most.`,
    `${ACCOUNTS} accounts, ${instances.reduce((sum, i) => sum + (NODES_OF[i.journey] || 0), 0)} nodes and ${instances.reduce((sum, i) => sum + (i.journey == "churn" ? 2 : 1), 0)} sessions are made.`,
    "",
    ...Object.keys(JOURNEYS).map(
      (name) =>
        `${name.padEnd(10)} ${String(count(name)).padStart(3)} journeys of ${String(JOURNEYS[name].length).padStart(2)} requests: ${count(name) * JOURNEYS[name].length}`
    ),
    "",
    ...turns.map((instance, index) => {
      const at = cursor.get(instance) || 0;
      cursor.set(instance, at + 1);
      return `${(index / rate).toFixed(1).padStart(7)}s  ${instance.journey} ${instance.n}: ${JOURNEYS[instance.journey][at][0]}`;
    }),
  ].join("\n");
};

const main = async () => {
  const args = process.argv.slice(2);
  const unknown = args.filter(
    (arg) =>
      arg.startsWith("--") &&
      !["network", "total", "rate", "in-flight", "out", "confirm", "dry"].includes(arg.slice(2))
  );
  if (unknown.length) throw new Error(`No flag ${unknown.join(", ")}`);
  const flag = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? fallback : args[at + 1];
  };
  const network = flag("network", "development.blossm.network");
  const asked = {
    total: Number(flag("total", 300)),
    rate: Number(flag("rate", 1)),
    inFlight: Number(flag("in-flight", 10)),
  };
  const planned = plan(asked);
  if (args.includes("--dry")) return console.log(describe(planned));

  console.log(`At most ${planned.total} requests to ${network}, ${planned.turns.length} of them at ${planned.rate} a second. No mail is sent.`);
  const out = flag("out");
  if (flag("confirm") != network || !out)
    throw new Error(`To run, pass --confirm ${network} and --out <directory>`);

  // The tag is made as an e2e run's is. Its directory holds nothing else:
  // the actors are held in memory.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stress-"));
  let result;
  try {
    result = await run({ network, tag: begin(scratch), ...asked });
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
  const git = (...command) =>
    execFileSync("git", command, {
      cwd: path.dirname(fileURLToPath(import.meta.url)),
      encoding: "utf8",
    }).trim();
  const report = {
    ...result.report,
    commit: git("rev-parse", "HEAD"),
    dirty: git("status", "--porcelain") != "",
  };
  const dir = path.join(out, `${report.startedAt.slice(0, 10)}-${report.runTag}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "report.md"), markdown(report));
  fs.writeFileSync(
    path.join(dir, "samples.ndjson"),
    result.samples.map((sample) => `${JSON.stringify(sample)}\n`).join("")
  );
  console.log(markdown(report));
  console.log(`Written to ${dir}`);
  process.exitCode = report.passed && report.valid ? 0 : 1;
};

if (process.argv[1] == fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
