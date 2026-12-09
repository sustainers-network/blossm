// A bounded run of real requests against the development network, to show
// there what the local stress tests show of the handlers: nothing accepted
// is lost, nothing is done twice, nobody is let in who should not be, and
// nothing answers 5xx or not at all. It sends no mail.
//
// Usage: node tools/stress/canary.mjs --dry [--rate ..] [--total ..]
//        node tools/stress/canary.mjs --confirm development.blossm.network
//          --out <directory> [--rate <per second>] [--total <requests>]
//          [--in-flight <requests>]
//        node tools/stress/canary.mjs --attach <owner evidence.json>
//          --report <a run's directory>
//
// The requests are offered on a fixed timetable: request i is due at i/rate
// seconds, whenever the ones before it are answered, and its latency is
// counted from when it was due. A run cannot pass by itself: what the
// queues held afterwards is the owner's to attach. See
// tools/stress/README.md.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { actor, begin, tokenHeader } from "../e2e/actor.mjs";
import { registerNode, start } from "../e2e/sign_in.mjs";

// The one network a run is sent to. A run leaves accounts, nodes and events
// for good, so no flag and no caller names another.
export const DEVELOPMENT = "development.blossm.network";
// What no flag raises: requests in one run, setup, polls and cleanup
// included; requests offered per second; requests waiting for an answer;
// minutes one invocation may take, from its first request to the end of
// its wait for the queues.
export const HARD = { total: 5000, rate: 20, inFlight: 50, minutes: 60 };
// Of those minutes: cleaning up gets at most 5, the wait for the queues is
// 2, and a minute is left for answers still out when the load is stopped.
const CLEANUP_MINUTES = 5;
const DRAIN = 120000;
const LOAD_MINUTES = HARD.minutes - CLEANUP_MINUTES - DRAIN / 60000 - 1;
// Accounts a run registers. An address gets five registrations in 15
// minutes, so a run leaves two for anything else from the same address.
const ACCOUNTS = 3;
// Nodes a run registers at most, each with a principal, a scene and a group.
const NODES = 20;
// How long after a write is accepted it may take to show in a view or in a
// principal's roles. A read that did not show it is sent again once the
// write is twice as old, and never sooner than 2 seconds on, so a write that
// is slow to show costs few requests.
const VISIBLE_WITHIN = 30000;
const ASK_AGAIN_AFTER = 2000;
// How many unexpected 5xx answers, or requests with no answer, stop a run.
const BURST = 3;
// Journeys in progress at one moment. Their steps take turns, so two steps
// of one journey are this many offers apart.
// ponytail: a fixed 10, so under 2 in 3 seconds a write would be read back
// after its 30 seconds, and the plan refuses the rate. Scale it with the
// rate if a slower profile is built on this.
const TOGETHER = 10;

const str = (value, pattern) => typeof value == "string" && pattern.test(value);
const exactly = (value, keys) =>
  value !== null &&
  typeof value == "object" &&
  !Array.isArray(value) &&
  Object.keys(value).sort().join() == keys.join();
const ROOT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const NAME = /^[a-z0-9]([a-z0-9.-]{0,98}[a-z0-9])?$/;
// A reference to a root, as receipts give them and commands take them.
export const isRef = (value) =>
  exactly(value, ["network", "root", "service"]) &&
  str(value.root, ROOT) &&
  str(value.service, NAME) &&
  str(value.network, NAME);
const credentials = ({ payload }) =>
  exactly(payload, ["password", "username"]) &&
  str(payload.username, /^stress-[0-9a-f]{6}-\d$/) &&
  str(payload.password, /^[\w-]{24}$/);
const principals = ({ payload, root }) =>
  str(root, ROOT) &&
  exactly(payload, ["principals"]) &&
  Array.isArray(payload.principals) &&
  payload.principals.length == 1 &&
  payload.principals.every(({ roles, ...principal }) =>
    isRef(principal) &&
    (roles === undefined ||
      (Array.isArray(roles) &&
        roles.length == 1 &&
        ["GroupMember", "GroupAdmin"].includes(roles[0])))
  );
const bare = ({ payload }, search) => payload === undefined && search == "";

// The requests a run may send. Each is given the body, and says whether it
// is one the journeys here make, down to every nested key and the form of
// every value. A request that is not here, or is shaped otherwise, is
// refused before it is sent. Nothing here sends mail or a text:
// `session.save` only with a username and a password, never an email.
export const ALLOWED = {
  "POST c.session.core/start": ({ payload }) =>
    exactly(payload, ["device"]) &&
    exactly(payload.device, ["agent", "platform", "type"]) &&
    Object.values(payload.device).every((part) => str(part, /^[a-z0-9-]{1,20}$/)),
  "POST c.session.core/save": credentials,
  "POST c.session.core/terminate": ({ payload }) => exactly(payload, []),
  "POST c.account.core/register": credentials,
  "POST c.node.system/register": ({ payload, headers }) =>
    exactly(payload, ["network"]) &&
    str(payload.network, /^stress-[0-9a-f]{6}-[a-z0-9-]{1,40}\.e2e\.example\.com$/) &&
    str(headers.idempotency, /^e2e-stress-[0-9a-f]{6}-[a-z0-9-]{1,40}$/),
  "POST c.group.core/add-principals": principals,
  "POST c.group.core/remove-principals": principals,
  "POST c.scene.core/delete": ({ payload }) =>
    exactly(payload, ["scene"]) && isRef(payload.scene),
  "GET f.session.core/terminated": bare,
  "GET f.principal.core/roles": bare,
  "GET f/public-key": ({ payload }, search) =>
    payload === undefined && /^\?version=\d{1,6}$/.test(search),
  "GET v.session/sessions": bare,
  "GET v/scenes": bare,
};
// Which of them may carry a root, and an idempotency value.
const ROOTED = ["POST c.group.core/add-principals", "POST c.group.core/remove-principals"];
const REPEATABLE = ["POST c.node.system/register"];

// How a step ended, when not as it should: `kind` is the gate it counts
// against. The message is written here and never holds what was sent or
// answered. `deadline` is when a pending read's write has to have shown.
class Outcome extends Error {
  constructor(kind, message, deadline) {
    super(message);
    this.kind = kind;
    this.deadline = deadline;
  }
}
const fail = (kind, message, deadline) => {
  throw new Outcome(kind, message, deadline);
};

// The route a request is for, or a refusal when the run may not send it.
export const route = (network, url, { method, body }) => {
  const { hostname, pathname, search } = new URL(url);
  const name = `${method} ${hostname.slice(0, -network.length - 1)}${pathname}`;
  let sent = {};
  let ok = hostname.endsWith(`.${network}`) && name in ALLOWED;
  if (ok && method == "POST") {
    sent = JSON.parse(body);
    const { headers } = sent;
    ok =
      search == "" &&
      (exactly(sent, ["headers", "payload"]) ||
        (ROOTED.includes(name) && exactly(sent, ["headers", "payload", "root"]))) &&
      (exactly(headers, ["issued"]) ||
        (REPEATABLE.includes(name) && exactly(headers, ["idempotency", "issued"])));
  } else if (ok) ok = body === undefined;
  if (!ok || !ALLOWED[name](sent, search))
    fail("refused", `not a request this run may send: ${name}`);
  return name;
};

// The settings of a run, or a refusal for one over a ceiling.
export const caps = ({ total = 400, rate = 1, inFlight = 10 } = {}) => {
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
  return { total, rate, inFlight };
};

// What every journey asks of an answer. An answer the address's own limit
// gave is the mix's mistake, and one that let in what should be refused is
// counted as that, whatever else the step would call it.
const reasonOf = (body) => {
  const reason = body?.info?.reason;
  return str(reason, /^[a-z_-]{1,40}$/) ? ` ${reason}` : "";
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
// A reference out of an answer, made again from its three parts alone:
// whatever else an answer holds there is never sent back.
const ref = (value, what) => {
  const made = { root: value?.root, service: value?.service, network: value?.network };
  check(isRef(made), `the ${what} in the answer is not a reference`);
  return made;
};
// A read of what a write did. The write named `key` has 30 seconds from when
// its answer came to show. A read that shows it proves that only if its own
// answer was read whole by then, since what it shows is in its body: one
// read later says nothing of when the write showed, and is `unproven`. A read that does not show it is `pending` and
// asked again when it was sent inside the 30 seconds, and a lost write when
// it was sent after them.
const shown = (w, key, condition, message) => {
  const deadline = w.written.get(key) + VISIBLE_WITHIN;
  const { sent, answered } = w.read();
  if (!condition)
    fail(
      sent >= deadline ? "lost" : "pending",
      sent >= deadline
        ? `${VISIBLE_WITHIN / 1000} seconds after its write: ${message}`
        : message,
      deadline
    );
  if (answered > deadline)
    fail(
      "unproven",
      `shown by a read answered ${((answered - deadline + VISIBLE_WITHIN) / 1000).toFixed(1)} seconds after its write`
    );
};

// The steps journeys share. Each sends one request.
const open = async (w, who) => {
  const { receipt } = await start(w, who);
  w.made.sessions++;
  w.wrote(who);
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
// The session `who` started, in the view of sessions.
const row = async (w, who) => {
  const { content } = expect(await who.view("session", "sessions"), 200);
  check(content.length <= 1, "one session has two rows", "duplicate");
  shown(w, who, content.length == 1, "the session is not in its view");
  check(
    content[0].headers.id == who.context().session.root,
    "the row is of another session than the token's"
  );
};
// Whether `who` is shown a scene, set against the write named `key`.
const sees = async (w, who, scene, wanted, key = scene.root) => {
  const rows = expect(await who.view(undefined, "scenes"), 200).content.filter(
    ({ headers }) => headers.id == scene.root
  );
  check(rows.length <= 1, "one scene has two rows", "duplicate");
  shown(
    w,
    key,
    rows.length == Number(wanted),
    wanted ? "the scene is not in the view" : "the scene is still in the view"
  );
};
// The admin role `who` was given over a scene's group when the scene was
// registered.
const admin = async (w, who, { scene, group }) =>
  shown(
    w,
    scene.root,
    expect(await who.fact("principal.core", "roles"), 200).some(
      (role) => role.id == "GroupAdmin" && role.subject.root == group.root
    ),
    "the role GroupAdmin is not held"
  );
const accountAdmin = async (w, who) =>
  check(
    expect(await who.fact("principal.core", "roles"), 200).some(
      (role) => role.id == "AccountAdmin" && role.subject.root == w.account.root
    ),
    "the role AccountAdmin is not held",
    "lost"
  );
// Registers a node in the session `who` has, or the same node once more. The
// scene it makes is kept on the list of what to delete.
const node = async (w, who, role) => {
  const receipt = await registerNode(w, who, {
    as: `stress-${w.tag}-${w.id}-${role}`,
    again: true,
  });
  const made = Object.fromEntries(
    ["node", "scene", "group", "principal"].map((part) => [part, ref(receipt[part], part)])
  );
  if (!w.scenes.has(made.scene.root)) {
    w.made.nodes++;
    w.wrote(made.scene.root);
  }
  w.scenes.set(made.scene.root, { who, scene: made.scene });
  return made;
};
const remove = async (w, who, scene) => {
  expect(await who.command("scene.core", "delete", { scene }), 202);
  w.wrote(scene.root);
  w.scenes.delete(scene.root);
};
const membership = async (w, m, command, roles) => {
  expect(
    await m.owner.command(
      "group.core",
      command,
      { principals: [{ ...m.visiting.principal, ...(roles && { roles }) }] },
      { root: m.home.group.root }
    ),
    202
  );
  w.wrote("membership");
};
const signIn = (w, who, password = w.account.password) =>
  who.command("session.core", "save", {
    username: w.account.username,
    password,
  });

// Each journey is the steps one person takes, in order, one request each. A
// step is given the journey's world `w` and its own notes `m`. Every write a
// view is filled from is read back there: each session started, each scene
// registered and each scene deleted.
export const JOURNEYS = {
  // Not in the mix: run first, once for each account the sign-ins use.
  prepare: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["sessions view", (w, m) => row(w, m.me)],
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
    ["roles", (w, m) => accountAdmin(w, m.me)],
    ["terminate", (w, m) => end(w, m.me)],
  ],
  // Not in the mix: run last, once for each account. One wrong password for
  // a username, of the five the address gets in 15 minutes.
  wrong: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["sessions view", (w, m) => row(w, m.me)],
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
    ["sessions view", (w, m) => row(w, m.me)],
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
    ["roles", (w, m) => accountAdmin(w, m.me)],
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
  // `home` is what the owner's node made and `visiting` what the guest's did.
  churn: [
    ["owner start", (w, m) => open(w, (m.owner = w.actor("owner")))],
    ["owner sessions view", (w, m) => row(w, m.owner)],
    ["owner node", async (w, m) => (m.home = await node(w, m.owner, "owner"))],
    ["owner sees own scene", (w, m) => sees(w, m.owner, m.home.scene, true)],
    ["owner roles", (w, m) => admin(w, m.owner, m.home)],
    ["guest start", (w, m) => open(w, (m.guest = w.actor("guest")))],
    ["guest sessions view", (w, m) => row(w, m.guest)],
    ["guest node", async (w, m) => (m.visiting = await node(w, m.guest, "guest"))],
    ["guest sees own scene", (w, m) => sees(w, m.guest, m.visiting.scene, true)],
    ["guest roles", (w, m) => admin(w, m.guest, m.visiting)],
    ["add", (w, m) => membership(w, m, "add-principals", ["GroupMember"])],
    ["guest sees", (w, m) => sees(w, m.guest, m.home.scene, true, "membership")],
    ["remove", (w, m) => membership(w, m, "remove-principals")],
    ["guest sees no more", (w, m) => sees(w, m.guest, m.home.scene, false, "membership")],
    ["guest deletes scene", (w, m) => remove(w, m.guest, m.visiting.scene)],
    ["guest scene gone", (w, m) => sees(w, m.guest, m.visiting.scene, false)],
    [
      "guest add refused",
      async (w, m) =>
        expect(
          await m.guest.command(
            "group.core",
            "add-principals",
            { principals: [{ ...m.visiting.principal, roles: ["GroupAdmin"] }] },
            { root: m.home.group.root }
          ),
          403
        ),
    ],
    ["owner deletes scene", (w, m) => remove(w, m.owner, m.home.scene)],
    ["owner scene gone", (w, m) => sees(w, m.owner, m.home.scene, false)],
    ["owner terminate", (w, m) => end(w, m.owner)],
    ["guest terminate", (w, m) => end(w, m.guest)],
  ],
  node: [
    ["start", (w, m) => open(w, (m.me = w.actor("me")))],
    ["sessions view", (w, m) => row(w, m.me)],
    ["register", async (w, m) => (m.home = await node(w, m.me, "me"))],
    ["scenes view", (w, m) => sees(w, m.me, m.home.scene, true)],
    ["roles", (w, m) => admin(w, m.me, m.home)],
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
    ["delete scene", (w, m) => remove(w, m.me, m.home.scene)],
    ["scenes view after", (w, m) => sees(w, m.me, m.home.scene, false)],
    ["terminate", (w, m) => end(w, m.me)],
  ],
};

// One round of the mix: how many journeys of each kind, which is their
// share of 25 starts (36%, 24%, 20%, 16%, 4%), and the nodes one registers.
export const ROUND = { lifecycle: 9, signin: 6, reads: 5, churn: 4, node: 1 };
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
// show at first and for cleaning up. The rest is filled with whole rounds of
// the mix, each kind spread evenly through its round. Once another round
// would register more nodes than a run may, rounds go on without the kinds
// that register one.
export const plan = (asked) => {
  const { total, rate, inFlight } = caps(asked);
  const calls = (list) => list.reduce((sum, i) => sum + JOURNEYS[i.journey].length, 0);
  const fixed = ["prepare", "wrong"].map((journey) =>
    Array.from({ length: ACCOUNTS }, (_, n) => ({ journey, n }))
  );
  const room = total - Math.max(40, Math.ceil(total / 10)) - calls(fixed.flat());
  const counts = Object.fromEntries(Object.keys(ROUND).map((name) => [name, 0]));
  const mixed = [];
  for (let nodes = 0; ; ) {
    const needs = Object.keys(NODES_OF).reduce(
      (sum, name) => sum + NODES_OF[name] * ROUND[name],
      0
    );
    const kinds = Object.keys(ROUND).filter(
      (name) => !NODES_OF[name] || nodes + needs <= NODES
    );
    const size = kinds.reduce((sum, name) => sum + ROUND[name], 0);
    const credit = Object.fromEntries(kinds.map((name) => [name, 0]));
    const round = [];
    for (let pick = 0; pick < size; pick++) {
      for (const name of kinds) credit[name] += ROUND[name];
      const next = kinds.reduce((a, b) => (credit[b] > credit[a] ? b : a));
      credit[next] -= size;
      round.push({ journey: next, n: counts[next]++ });
    }
    if (calls(mixed) + calls(round) > room) break;
    mixed.push(...round);
    if (kinds.length == Object.keys(ROUND).length) nodes += needs;
  }
  if (!mixed.length)
    throw new Error(`--total ${total} is too small for one round of the mix`);
  const instances = [...fixed[0], ...mixed, ...fixed[1]];
  const turns = [
    ...interleave(fixed[0], ACCOUNTS),
    ...interleave([...mixed, ...fixed[1]], TOGETHER),
  ];
  // A write is read back at its journey's next turn, or the one after.
  if ((2 * TOGETHER * 1000) / rate > VISIBLE_WITHIN)
    throw new Error(
      `--rate ${rate} is too slow: a write would be read back after the ${VISIBLE_WITHIN / 1000} seconds it has to show in`
    );
  if (turns.length / rate > LOAD_MINUTES * 60)
    throw new Error(
      `${turns.length} requests at ${rate} a second take over ${LOAD_MINUTES} minutes, all the load gets of a run's ${HARD.minutes}`
    );
  return { total, rate, inFlight, reserve: total - turns.length, instances, turns };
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
  unproven: "readbacks too late to prove their 30 seconds",
};
const DRAIN_EVIDENCE =
  "queue backlog and dead letters after the two-minute drain: the owner's export for the run's window, attached with --attach";

// How a report reads in one line. Only owner evidence makes a run pass.
const verdict = (r) =>
  !r.clientPassed
    ? "FAILED"
    : !r.valid
      ? "FAILED: the runner itself was late, so its numbers say nothing"
      : r.incomplete
        ? "INCOMPLETE: the client gates passed, the owner's queue evidence is missing"
        : r.passed
          ? "passed"
          : "FAILED: the owner's evidence shows backlog or dead letters";

// Runs the plan and answers the report and the samples. Without
// `testTransport` the requests go out with `fetch`, and only to the
// development network. `testTransport` stands in for `fetch` in a test,
// `now` and `sleep` are the clock, in milliseconds, for a test to give, and
// `loopDelay` starts the measure of how late this process's own event loop
// ran and answers a function that ends it.
export const run = async ({
  network = DEVELOPMENT,
  tag,
  testTransport,
  timeout = 30000,
  now = () => performance.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  loopDelay = () => {
    const loop = monitorEventLoopDelay({ resolution: 10 });
    loop.enable();
    // The monitor's delay is its own 10 milliseconds and what the loop added.
    return () => (loop.disable(), Math.max(0, loop.percentile(99) / 1e6 - 10));
  },
  ...asked
}) => {
  if (!testTransport && network != DEVELOPMENT)
    throw new Error(`A run is only sent to ${DEVELOPMENT}`);
  const fetchFn = testTransport || fetch;
  const { total, rate, inFlight, reserve, instances: planned, turns } = plan(asked);
  const samples = [];
  const counts = Object.fromEntries(Object.keys(GATES).map((kind) => [kind, 0]));
  const made = { accounts: 0, sessions: 0, nodes: 0 };
  const accounts = Array.from({ length: ACCOUNTS }, (_, n) => ({
    username: `stress-${tag}-${n}`,
    password: randomBytes(18).toString("base64url"),
  }));
  let calls = 0;
  // Requests sent whose answer has not come whole, and the most there were.
  let flying = 0;
  let high = 0;
  let abort;
  const full = () => `${flying} requests were waiting for an answer, the limit`;
  const t0 = now();
  const began = Date.now();
  const wall = (at) => new Date(began + at - t0).toISOString();
  const stopAt = t0 + LOAD_MINUTES * 60000;
  const stopped = () =>
    (abort ||=
      now() >= stopAt
        ? `the ${LOAD_MINUTES} minutes a run's load gets were up`
        : undefined);
  const loopEnded = loopDelay();
  // Requests sent to read again what did not show at first.
  let polls = 0;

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
    // Every request of the instance goes through here, whatever sends it: a
    // turn, a read sent again or cleaning up. It is checked against the
    // list, the run's ceiling and how many requests are out, counted, and
    // timed on the step's sample. `fetch` answers when the headers are in,
    // so the request stays counted as out until its body has been read
    // whole, and a body that stops is a request with no answer. A redirect
    // is not followed: it would send the request on to a host nothing here
    // checked.
    const guarded = async (url, init) => {
      const sample = instance.sample;
      sample.route = route(network, url, init);
      if (calls >= total) fail("refused", "the run's ceiling of requests is reached");
      if (flying >= inFlight) fail("full", (abort ||= full()));
      calls++;
      high = Math.max(high, ++flying);
      const sent = now();
      sample.started = Math.round(sent - t0);
      const unanswered = (error) => {
        flying--;
        const timed = ["TimeoutError", "AbortError"].includes(error.name);
        sample.unanswered = sample.status
          ? timed ? "the body timed out" : "the body was cut off"
          : timed ? "timeout" : "no connection";
        throw error;
      };
      const response = await fetchFn(url, { ...init, redirect: "error" }).catch(unanswered);
      sample.status = response.status;
      sample.headers = Math.round(now() - sent);
      return {
        status: response.status,
        headers: response.headers,
        text: async () => {
          const text = await response.text().catch(unanswered);
          flying--;
          sample.body = Math.round(now() - sent);
          return text;
        },
      };
    };
    const written = new Map();
    instance.world = {
      expect,
      check,
      tag,
      made,
      written,
      // When the request of the step now running was sent and when its
      // answer's body was read whole, and that a write was accepted just
      // now: all on the run's clock.
      read: () => ({
        sent: instance.sample.started,
        answered: instance.sample.started + instance.sample.body,
      }),
      wrote: (key) => written.set(key, Math.round(now() - t0)),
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
      instance.deadline = error.deadline;
    }
    const ended = now();
    if (sample.unanswered) [kind, detail] = ["timeout", sample.unanswered];
    else if (sample.status >= 500) [kind, detail] = ["5xx", `answered ${sample.status}`];
    sample.latency = Math.round(ended - due);
    if (sample.started != undefined)
      sample.service = Math.round(ended - t0 - sample.started);
    sample.outcome = kind;
    if (detail) sample.detail = detail;
    return kind;
  };

  // What is left to clean up, in requests. What the run keeps back beyond
  // its timetable pays for that first, and for reading again with the rest.
  const owed = () =>
    instances.reduce(
      (sum, { world, actors }) =>
        sum + world.scenes.size + actors.filter((who) => who.token()).length,
      0
    );

  // The next step of an instance. A read that is pending is sent again when
  // its write is twice as old as at the last read. The last but one is sent
  // as long before the write's 30 seconds are up as the read before it took
  // from being sent to its body being read whole, so that a write that shows
  // in time can still be proven. The
  // last is sent the moment they are up, and tells a lost write from one
  // that cannot be proven. A read that proved nothing is counted and the
  // journey goes on. Any other failure ends the instance: what follows
  // builds on each step.
  const turn = async (instance, due) => {
    // Once a run is stopped, a turn that waited behind its journey's last
    // answer is not taken.
    if (stopped() || instance.broken || instance.cursor >= instance.steps.length) return;
    const step = instance.steps[instance.cursor];
    let kind = await exec(instance, step, "load", due);
    while (kind == "pending") {
      const { started, body } = instance.sample;
      const age = started - (instance.deadline - VISIBLE_WITHIN);
      const inTime = instance.deadline - body;
      const next =
        started >= inTime
          ? instance.deadline
          : Math.min(inTime, started + Math.max(ASK_AGAIN_AFTER, age));
      await sleep(Math.max(0, next - (now() - t0)));
      if (stopped()) return;
      if (polls + owed() >= reserve) {
        kind = "unproven";
        instance.sample.detail = "not read again: the requests left are for cleaning up";
        break;
      }
      polls++;
      kind = await exec(instance, step, "poll", now());
    }
    if (kind in counts) counts[kind]++;
    if (kind == "ok" || kind == "unproven") return void instance.cursor++;
    instance.broken = true;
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
    if (stopped()) break;
    if (flying >= inFlight) {
      abort = full();
      break;
    }
    const instance = byPlan.get(entry);
    offered++;
    lateness.push(now() - due);
    instance.tail = instance.tail.then(() => turn(instance, due));
  }
  await Promise.all(instances.map((instance) => instance.tail));
  const loadEnded = now();
  const unfinished = instances.filter(
    ({ cursor, steps }) => cursor < steps.length
  ).length;

  // Cleanup, after an abort too: each scene still there is deleted by the
  // session that made it, then each session still held is ended. Nothing is
  // tried twice, and nothing is started once cleaning up has had its 5
  // minutes. What fails or is not tried is left and listed.
  const cleaned = { scenes: 0, sessions: 0 };
  const left = [];
  const graceEnds = loadEnded + CLEANUP_MINUTES * 60000;
  const tidy = async (instance, what, fn) => {
    if (now() >= graceEnds)
      return left.push(
        `${instance.world.id}: a ${what}, not tried: the ${CLEANUP_MINUTES} minutes for cleaning up were over`
      );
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
  const sendingEnded = now();

  const gates = Object.fromEntries(
    Object.entries(GATES).map(([kind, name]) => [
      name,
      { count: counts[kind], pass: counts[kind] == 0 },
    ])
  );
  gates["ran to its end"] = { count: unfinished, pass: !abort && unfinished == 0 };
  const clientPassed = Object.values(gates).every(({ pass }) => pass);
  // The drain: what the run queued gets two minutes to be worked off before
  // the owner reads the queues. A run that already failed needs no evidence.
  if (clientPassed) await sleep(DRAIN);
  const loopP99 = loopEnded();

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
  const latenessP95 = spread(lateness).p95;
  const valid = loopP99 <= 20 && latenessP95 <= 1000 / rate;
  // Read once: the report's end is the end of the window its evidence is
  // for, to the millisecond.
  const ended = wall(now());
  const report = {
    schema: 2,
    profile: "canary",
    runTag: tag,
    target: network,
    startedAt: wall(t0),
    endedAt: ended,
    caps: { total, rate, inFlight, reserve, ceilings: HARD },
    // `passed` is the whole verdict, and stays false until the owner's
    // evidence is attached: the client gates alone are `clientPassed`.
    passed: false,
    clientPassed,
    incomplete: clientPassed && valid,
    // A run whose own machine was late says nothing of the network.
    valid,
    runner: { eventLoopP99Ms: Math.round(loopP99), schedulerLatenessP95Ms: latenessP95 },
    abort: abort || null,
    gates,
    // What the owner's export has to cover: from the first request to the
    // end of the drain.
    evidence: {
      from: wall(t0),
      to: ended,
      drainedSeconds: clientPassed ? DRAIN / 1000 : 0,
      lastRequestAt: wall(sendingEnded),
      owner: null,
    },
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
        ["load", "poll", "cleanup"].map((phase) => [
          phase,
          samples.filter((s) => s.phase == phase && s.started != undefined).length,
        ])
      ),
      byStatus: classes,
    },
    // Milliseconds. `latency` is from when the request was due, `service`
    // from when it was sent to when its body was read and checked.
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
      readAgain: samples.filter(({ phase }) => phase == "poll").length,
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
      DRAIN_EVIDENCE,
      "Cloud Run, Cloud SQL, Pub/Sub and Cloud Tasks telemetry",
      "deployed revision and configuration",
      "bytes sent and received",
      "journeys not run: registration collision, the limit boundaries, the authenticator factor, and keys, DNS and connections",
      TASKS_UNOBSERVED,
    ],
  };
  return { report, samples };
};

// What a passing run still does not show, with or without evidence.
const TASKS_UNOBSERVED =
  "Cloud Tasks retry exhaustion: a task that runs out of tries is deleted, and nothing read here observes that";

// A report with the owner's evidence in it, and its verdict worked out
// again. The evidence is a reading of every subscription and queue once the
// drain was over, as tools/stress/evidence.mjs writes it:
//   { "window": { "from": "<ISO time>", "to": "<ISO time>" },
//     "subscriptions": { "<name>": { "backlog": 0, "deadLetters": 0 },
//                        "<name>": { "backlog": 0, "deadLetters": null } },
//     "queues": { "<name>": { "backlog": 0, "deadLetters": null } } }
// `backlog` is what was still waiting after the drain. `deadLetters` is what
// a subscription forwarded to its dead letters in the window, and `null`
// where that does not apply: a subscription with no dead-letter policy, and
// every queue, since Cloud Tasks has no dead letters. `null` is never a
// zero and never a missing reading: a field left out is refused.
// The window has to cover the report's `evidence.from` to `evidence.to`,
// and there has to be at least one of each. The run passes when every
// backlog is 0 and every count of dead letters that applies is 0. Only names
// and counts are taken into the report.
export const attach = (report, given) => {
  const bad = (what) => {
    throw new Error(`The evidence is not usable: ${what}`);
  };
  const time = (value) => (typeof value == "string" ? Date.parse(value) : NaN);
  const [from, to] = [time(given?.window?.from), time(given?.window?.to)];
  if (!(from <= Date.parse(report.evidence.from) && to >= Date.parse(report.evidence.to)))
    bad(`its window has to cover ${report.evidence.from} to ${report.evidence.to}`);
  const count = (value) => Number.isSafeInteger(value) && value >= 0;
  // Built from entries, so that no name, `__proto__` included, is anything
  // but a key.
  const taken = (kind) => {
    const entries = exactly(given[kind], Object.keys(given[kind] || {}).sort())
      ? Object.entries(given[kind])
      : [];
    if (!entries.length) bad(`no ${kind}`);
    return Object.fromEntries(
      entries.map(([name, counted]) => {
        if (!str(name, /^[\w.-]{1,200}$/)) bad(`a name among the ${kind}`);
        if (
          !exactly(counted, ["backlog", "deadLetters"]) ||
          !count(counted.backlog) ||
          !(counted.deadLetters === null || (kind == "subscriptions" && count(counted.deadLetters)))
        )
          bad(
            `${name} needs backlog, a count, and deadLetters, ${kind == "queues" ? "null: a queue has none" : "a count or null"}`
          );
        return [name, { backlog: counted.backlog, deadLetters: counted.deadLetters }];
      })
    );
  };
  const owner = {
    window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
    subscriptions: taken("subscriptions"),
    queues: taken("queues"),
  };
  // Backlog and forwards are held apart and never added up: a message a
  // subscription forwarded is also backlog of the dead letters' own
  // subscription.
  owner.pass = [...Object.values(owner.subscriptions), ...Object.values(owner.queues)].every(
    ({ backlog, deadLetters }) => backlog == 0 && (deadLetters === null || deadLetters == 0)
  );
  return {
    ...report,
    passed: report.clientPassed && report.valid && owner.pass,
    incomplete: false,
    evidence: { ...report.evidence, owner },
    missing: [
      ...report.missing.filter((line) => line != DRAIN_EVIDENCE && line != TASKS_UNOBSERVED),
      TASKS_UNOBSERVED,
    ],
  };
};

// The rows of a report for what the owner's evidence shows.
const ownerRows = (r) => {
  const { owner } = r.evidence;
  if (!owner)
    return [
      `| all subscription and queue backlog after the drain, and configured Pub/Sub dead-letter forwards during the evidence window | not attached | ${r.clientPassed ? "MISSING" : "not needed: the run failed"} |`,
    ];
  const all = [...Object.values(owner.subscriptions), ...Object.values(owner.queues)];
  const sum = (list, field) => list.reduce((total, counted) => total + counted[field], 0);
  const applies = all.filter(({ deadLetters }) => deadLetters !== null);
  const [backlog, forwards] = [sum(all, "backlog"), sum(applies, "deadLetters")];
  return [
    `| backlog after the drain, of ${Object.keys(owner.subscriptions).length} subscriptions and ${Object.keys(owner.queues).length} queues | ${backlog} | ${backlog ? "FAIL" : "pass"} |`,
    `| Pub/Sub dead-letter forwards during the evidence window, of the ${applies.length} subscriptions with a dead-letter policy (not applicable to ${all.length - applies.length} subscriptions and queues) | ${forwards} | ${forwards ? "FAIL" : "pass"} |`,
  ];
};

export const markdown = (r) =>
  [
    `# Stress canary ${r.runTag}: ${verdict(r)}`,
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
    ...ownerRows(r),
    "",
    r.evidence.owner
      ? `The owner's evidence covers ${r.evidence.owner.window.from} to ${r.evidence.owner.window.to}.`
      : `The owner's evidence has to cover ${r.evidence.from} to ${r.evidence.to}, which ends ${r.evidence.drainedSeconds} seconds after the last request.`,
    `Answers: ${Object.entries(r.requests.byStatus).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}.`,
    `Read again before showing: ${r.convergence.readAgain}.`,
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

// What the command exits with: 0 for a run that passed with the owner's
// evidence, 1 for one that failed, 3 for one whose client gates passed and
// whose evidence is still missing. 2 is a refusal: nothing was sent.
const exitCode = (r) => (r.passed ? 0 : r.incomplete ? 3 : 1);
const write = (dir, report) => {
  fs.writeFileSync(path.join(dir, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, "report.md"), markdown(report));
};

const main = async () => {
  const args = process.argv.slice(2);
  const unknown = args.filter(
    (arg) =>
      arg.startsWith("--") &&
      !["total", "rate", "in-flight", "out", "confirm", "dry", "attach", "report"].includes(arg.slice(2))
  );
  if (unknown.length) throw new Error(`No flag ${unknown.join(", ")}`);
  const flag = (name, fallback) => {
    const at = args.indexOf(`--${name}`);
    return at < 0 ? fallback : args[at + 1];
  };

  if (args.includes("--attach")) {
    const dir = flag("report");
    if (!dir) throw new Error("To attach evidence, pass --attach <evidence.json> --report <a run's directory>");
    const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
    const report = attach(read(path.join(dir, "report.json")), read(flag("attach")));
    write(dir, report);
    console.log(`${report.runTag}: ${verdict(report)}`);
    return void (process.exitCode = exitCode(report));
  }

  const asked = {
    total: Number(flag("total", 400)),
    rate: Number(flag("rate", 1)),
    inFlight: Number(flag("in-flight", 10)),
  };
  const planned = plan(asked);
  if (args.includes("--dry")) return console.log(describe(planned));

  console.log(`At most ${planned.total} requests to ${DEVELOPMENT}, ${planned.turns.length} of them at ${planned.rate} a second. No mail is sent.`);
  const out = flag("out");
  if (flag("confirm") != DEVELOPMENT || !out)
    throw new Error(`To run, pass --confirm ${DEVELOPMENT} and --out <directory>`);

  // The tag is made as an e2e run's is. Its directory holds nothing else:
  // the actors are held in memory.
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "stress-"));
  let result;
  try {
    result = await run({ tag: begin(scratch), ...asked });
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
  write(dir, report);
  fs.writeFileSync(
    path.join(dir, "samples.ndjson"),
    result.samples.map((sample) => `${JSON.stringify(sample)}\n`).join("")
  );
  console.log(markdown(report));
  console.log(`Written to ${dir}`);
  process.exitCode = exitCode(report);
};

if (process.argv[1] == fileURLToPath(import.meta.url))
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
