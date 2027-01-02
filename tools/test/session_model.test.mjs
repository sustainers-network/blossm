// A session through every one of its commands, in sequences and overlaps that
// fast-check draws: started, upgraded, given tokens, refreshed, delegated,
// moved between scenes and ended, while an account's password changes beside
// it. Where concurrent_runs.test.mjs holds two runs at one chosen point, this
// draws the commands themselves, and shrinks a failure to its shortest run.
//
// The first test runs the commands one after another against a model: a few
// plain fields for each session that say what every command must answer. The
// second sends up to three at one moment and lets fast-check's scheduler pick
// the order their reads and writes of the session and the account take.
//
// The commands and the stores' handlers are the real ones, on
// tools/runtime.mjs, which models the database. A token here is what the
// command asked to have signed, as JSON, so nothing asks a key of anything.
// The seeds are fixed: every run of this file draws the same.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import * as fc from "fast-check";
import runtime from "../runtime.mjs";
import { violations } from "../stress/invariants.mjs";
import starting from "../../services/core/domains/session/commands/start/deps.js";
import accessing from "../../services/core/domains/session/commands/access/deps.js";
import refreshing from "../../services/core/domains/session/commands/refresh/deps.js";
import delegating from "../../services/core/domains/session/commands/delegate/deps.js";
import changing from "../../services/core/domains/session/commands/change_scene/deps.js";

const signing = [starting, accessing, refreshing, delegating, changing];
const real = signing.map(({ signer, createJwt }) => ({ signer, createJwt }));
for (const deps of signing)
  Object.assign(deps, {
    signer: async () => ({}),
    createJwt: async ({ options, payload }) => JSON.stringify({ options, payload }),
  });
after(() => signing.forEach((deps, index) => Object.assign(deps, real[index])));

// What a token says, as the command it is next sent to is handed it: the
// context, and the claims. The claims are read once, when the token is made,
// so its expiry is one number. They carry `act`, `scopes`, `allowedRoots` and
// `maxCost`, which is where `session.delegate` reads what its caller holds.
const read = (token) => {
  const {
    options: { issuer, audience, subject, expiresAt, expiresIn },
    payload: { context, ...carried },
  } = JSON.parse(token);
  return {
    context,
    claims: {
      iss: issuer,
      aud: audience,
      ...(subject && { sub: subject }),
      exp: expiresAt ?? Math.floor((Date.now() + expiresIn) / 1000),
      ...carried,
    },
  };
};

const network = "local.network";
const core = "services/core/domains";
const system = "services/system/domains";
const ref = (root, service = "core") => ({ root, service, network });

const accounts = [ref("some-account-root"), ref("some-other-account-root")];
// The first is in the group of the scenes below. The second is in no group.
const principals = [ref("some-principal-root"), ref("some-other-principal-root")];
const group = ref("some-group-root");
// Two scenes of that group, one of a group nobody here is in, and one of that
// group that was deleted. Each is of a node of its own.
const scenes = {
  open: { group },
  next: { group },
  foreign: { group: ref("some-other-group-root") },
  deleted: { group, deleted: true },
};
for (const [name, scene] of Object.entries(scenes))
  Object.assign(scene, {
    root: `some-${name}-scene-root`,
    subject: { domain: "node", ...ref(`some-${name}-node-root`, "system") },
  });

const r = await runtime({
  network,
  stores: [
    ...["session", "account", "principal", "scene", "group"].map(
      (domain) => `${core}/${domain}/event_store`
    ),
    `${system}/key/event_store`,
  ],
  commands: [
    "start",
    "upgrade",
    "access",
    "refresh",
    "delegate",
    "change_scene",
    "terminate",
  ].map((name) => `${core}/session/commands/${name}`),
  // What `session.start` asks of a session that comes from another network.
  facts: [
    `${system}/key/facts/state`,
    `${system}/key/facts/valid`,
    `${core}/scene/facts/deleted`,
  ],
});
const sessions = r.store("core.session");
const subject = { ...group, domain: "group" };
await r.store("core.principal").seed([
  {
    root: principals[0].root,
    action: "set-group-roles",
    payload: { subject, roles: [{ id: "GroupMember", subject }], revision: 0 },
  },
]);
await r.store("core.scene").seed(
  Object.values(scenes).flatMap(({ root, group, subject, deleted }) => [
    { root, action: "register", payload: { group, subject } },
    ...(deleted
      ? [{ root, action: "delete", payload: { deleted: new Date().toISOString() } }]
      : []),
  ])
);
// Every run starts from here.
const seeded = r.committedState();
// The clock is the one thing a run can't move, so a deadline is moved
// instead: a refresh token runs out by an event that dates its expiry back.
const past = new Date(Date.now() - 1000).toISOString();

// A session as its store and its account's store hold it: whether it has
// ended, and whether a change of its account's password or second proof,
// made from another session, has put it out.
const standing = async (root) => {
  const { state } = await sessions.aggregate(root);
  const account =
    state.account &&
    (await r.store("core.account").aggregate(state.account.root))?.state;
  return {
    state,
    ended: !!(state.terminated || state.compromised),
    revoked:
      !!account &&
      (state.credentialVersion ?? 0) < (account.credentialVersion ?? 0) &&
      root !== account.credentialVersionSession,
  };
};

// Whether a reply hands its caller a token of any kind.
const minted = ({ statusCode, body }) =>
  statusCode < 300 &&
  !!(body?.accessToken || body?.refreshToken || body?._tokens?.length);
// An error that is no refusal is a fault of the test or the command.
const answered = (reply) => {
  if (reply.error && !reply.statusCode) throw reply.error;
  return reply;
};

// A request about a session. Whatever it is and whatever the model expects of
// it, it is handed a token only if the session stood when it was sent: the
// store says so, not the model.
const ask = async (root, id, sent) => {
  const before = root && (await standing(root));
  const reply = answered(await r.request(id, sent));
  if (minted(reply) && before)
    assert.ok(
      !before.ended && !before.revoked,
      `${id} signed for a session that ${before.ended ? "had ended" : "was put out"}`
    );
  return reply;
};

// One session's events are in order, and the one that ends it is its last:
// nothing is written to a session after it ended.
const ending = ["terminate", "compromise"];
const closed = (root) => {
  const log = sessions
    .events()
    .filter(({ headers }) => headers.root == root)
    .map(({ headers }) => headers.action);
  const end = log.findIndex((action) => ending.includes(action));
  assert.ok(
    end == -1 || end == log.length - 1,
    `a session's events run on after it ended: ${log.join(", ")}`
  );
};

// How deep a chain of agents is, and whether a scope is within those granted.
const depth = (act) => (act ? 1 + depth(act.act) : 0);
const within = (scope, granted) =>
  granted.some(
    (held) =>
      held == "*" ||
      held == scope ||
      (held.endsWith(":*") && scope.startsWith(held.slice(0, -1)))
  );
// A delegated token against the one it was asked with: one agent deeper and
// no deeper than four, and on every axis no more than its parent. A limit the
// parent has is a limit the child has.
const narrower = (parent, child) => {
  assert.equal(depth(child.act), depth(parent.act) + 1);
  assert.ok(depth(child.act) <= 4, "a chain of agents is deeper than four");
  assert.deepEqual(child.act.act, parent.act);
  if (parent.scopes)
    assert.deepEqual(
      child.scopes.filter((scope) => !within(scope, parent.scopes)),
      [],
      "scopes its parent lacks"
    );
  if (parent.allowedRoots)
    assert.deepEqual(
      (child.allowedRoots || ["every root"]).filter(
        (root) => !parent.allowedRoots.includes(root)
      ),
      [],
      "roots its parent lacks"
    );
  if (parent.maxCost !== undefined)
    assert.ok(child.maxCost <= parent.maxCost, "a higher cost than its parent's");
  assert.ok(child.exp <= parent.exp, "a later expiry than its parent's");
};

// The model. Each session is what it was last answered with (`context`,
// `claims`, `refresh`), the refresh tokens it has used (`rotated`), the newest
// token of each chain of agents (`chain`), and what its store is to hold:
// `ended`, `compromised`, `account`, `principal`, `version`, `scene`.
// `lapsed` is a refresh token that ran out. `credentials` is each account's
// version and the session that last changed it.
const fresh = () => ({ sessions: [], credentials: new Map() });
const credential = (m, account) =>
  m.credentials.get(account.root) ?? { version: 0 };
const revoked = (m, s) =>
  !!s.account &&
  s.version < credential(m, s.account).version &&
  s.root != credential(m, s.account).by;
const of = (m, index) => m.sessions[index % m.sessions.length];

// The store holds each session as the model says. A session that has an
// account has the account it was first seen with, and the principal it was
// first seen with beside one: read from the store, whatever the model
// expected. A session with an account and no principal can still be given
// one, which is the first it is seen with.
const agreed = async (m) => {
  for (const s of m.sessions) {
    const { state, ended, revoked: out } = await standing(s.root);
    const held = {
      ended,
      compromised: !!state.compromised,
      account: state.account,
      principal: state.principal,
      version: state.credentialVersion ?? 0,
      scene: state.scene?.root,
      generation: state.refreshGeneration,
      revoked: out,
    };
    assert.deepEqual(held, {
      ended: !!s.ended,
      compromised: !!s.compromised,
      account: s.account,
      principal: s.principal,
      version: s.version,
      scene: s.scene,
      generation: s.rotated.length,
      revoked: revoked(m, s),
    });
    assert.ok(!state.compromised || state.terminated, "compromised and not ended");
    if (state.account)
      for (const key of ["account", "principal"]) {
        s.kept ??= {};
        s.kept[key] ??= state[key];
        assert.deepEqual(
          state[key],
          s.kept[key],
          `a session with an account changed its ${key}`
        );
      }
    closed(s.root);
  }
  assert.deepEqual(violations(sessions.events()), []);
};

// What the runs below met, so that a seed which stops meeting them is seen.
const met = new Set();

// A command of the model: `run` is sent to the session at `index`, and every
// run ends with the store and the model compared.
const command =
  (name, { check = () => true, run }) =>
  (index, ...args) => ({
    check: (m) => check(m, index, ...args),
    run: async (m) => {
      await run(m, index === undefined ? undefined : of(m, index), ...args);
      await agreed(m);
    },
    toString: () => `${name}(${JSON.stringify([index, ...args]).slice(1, -1)})`,
  });

const device = (platform) => ({ type: "desktop", platform, agent: "some-agent" });
const start = command("start", {
  check: (m) => m.sessions.length < 3,
  run: async (m, _, platform) => {
    const reply = await ask(undefined, "start.session.core", {
      payload: { device: device(platform) },
    });
    assert.equal(reply.statusCode, 202);
    const [{ value: refresh }] = reply.body._tokens;
    // A browser keeps its refresh token in a cookie and is told nothing of it.
    assert.equal(reply.body.refreshToken, platform == "browser" ? undefined : refresh);
    const token = read(reply.body.accessToken);
    assert.deepEqual(token.context, reply.body.context);
    m.sessions.push({
      root: reply.body.context.session.root,
      ...token,
      refresh,
      rotated: [],
      chain: [],
      version: 0,
      account: undefined,
      principal: undefined,
      scene: undefined,
    });
  },
});

// A start from another network, in the name of a key nobody made.
const intrude = command("intrude", {
  run: async () => {
    const before = sessions.events().length;
    const reply = await ask(undefined, "start.session.core", {
      payload: { device: device("api") },
      context: { network: "some.other-network", origin: { root: "some-key-root" } },
    });
    assert.equal(reply.statusCode, 401);
    assert.equal(sessions.events().length, before);
  },
});

const upgrades = {
  nothing: {},
  principal: { principal: principals[0] },
  "other-principal": { principal: principals[1] },
  account: { account: accounts[0], principal: principals[0] },
  "other-account": { account: accounts[1] },
};
const upgrade = command("upgrade", {
  run: async (m, s, kind) => {
    const payload = upgrades[kind];
    const keys = Object.keys(payload);
    const holds = keys.every((key) => isDeepStrictEqual(payload[key], s[key]));
    const kept =
      (payload.account && s.account) ||
      (payload.principal && s.account && s.principal);
    const expected = !keys.length
      ? 204
      : holds
      ? 202
      : kept
      ? 409
      : s.ended
      ? 400
      : 202;
    const reply = await ask(s.root, "upgrade.session.core", {
      payload,
      context: s.context,
    });
    assert.equal(reply.statusCode, expected);
    assert.ok(!minted(reply), "an upgrade signs nothing");
    if (expected == 409) met.add("a session with an account was refused another");
    if (expected != 202) return;
    s.context = { ...s.context, ...payload };
    assert.deepEqual(reply.body.context, s.context);
    if (holds) return;
    Object.assign(s, payload);
    if (payload.account) s.version = credential(m, payload.account).version;
  },
});

// The context a token is asked for with: the session's own, or one with
// something the session does not hold.
const twists = {
  own: () => ({}),
  key: () => ({ key: ref("some-key-root", "system") }),
  connection: () => ({ connection: ref("some-connection-root", "system") }),
  scene: () => ({ scene: ref(scenes.foreign.root) }),
  principal: (s) => ({
    principal: principals.find(({ root }) => root != s.principal?.root),
  }),
  account: (s) => ({
    account: accounts.find(({ root }) => root != s.account?.root),
  }),
};

const access = command("access", {
  run: async (m, s, twist) => {
    const context = { ...s.context, ...twists[twist](s) };
    const reply = await ask(s.root, "access.session.core", {
      context,
      claims: s.claims,
    });
    const out = s.ended || revoked(m, s);
    assert.equal(reply.statusCode, out ? 400 : twist == "own" ? 200 : 403);
    if (out && revoked(m, s)) met.add("a session put out was refused a token");
    if (reply.statusCode != 200) return;
    const token = read(reply.body.accessToken);
    assert.deepEqual(token.context, context);
    assert.ok(token.claims.exp <= s.claims.exp, "outlives its caller's token");
    s.claims = token.claims;
  },
});

const refresh = command("refresh", {
  check: (m, index, which) => which.stale === undefined || of(m, index).rotated.length > 0,
  run: async (m, s, which, source) => {
    const token =
      which.stale !== undefined
        ? s.rotated.at(-1 - (which.stale % s.rotated.length))
        : { current: s.refresh, forged: `s_${s.root}_${"x".repeat(43)}` }[which] ??
          "some-garbage";
    const reuse = which.stale !== undefined && !s.ended;
    const good = which === "current" && !s.ended && !s.lapsed && !revoked(m, s);
    const reply = await ask(which === "garbage" ? undefined : s.root, "refresh.session.core", {
      token,
      options: { tokenSource: source },
    });
    assert.equal(reply.statusCode, good ? 202 : 401);
    // A used token is drawn from the last twenty, which is as many as a
    // session keeps, so it is always one the session still knows.
    if (reuse) {
      Object.assign(s, { ended: true, compromised: true });
      met.add("a used refresh token ended its session");
    }
    if (!good) return assert.ok(!minted(reply), "a refused refresh signed");
    const [{ value: next }] = reply.body._tokens;
    assert.equal(reply.body.refreshToken, source == "cookie" ? undefined : next);
    assert.notEqual(next, token);
    const access = read(reply.body.accessToken);
    // A refresh gives the session back what its last token said of it.
    assert.deepEqual(reply.body.context, s.context);
    assert.deepEqual(access.context, s.context);
    s.rotated.push(s.refresh);
    Object.assign(s, { refresh: next, claims: access.claims });
    if (s.account) s.version = credential(m, s.account).version;
  },
});

const vocabulary = [
  "*",
  "item.shop:*",
  "item.shop:create",
  "item.shop:read",
  "session.core:read",
];
const roots = ["some-root-a", "some-root-b", "some-root-c"];
const picked = (pool, picks) =>
  pool.length ? [...new Set(picks.map((n) => pool[n % pool.length]))] : [];

// One delegation after another, each asked by whoever `from` says: the
// session with its own token, which starts a chain, or the last agent of the
// chain with the token it was given. `reach` is what is asked for: `within`
// what the asker holds, or `any` of everything.
const delegate = command("delegate", {
  run: async (m, s, links) => {
    for (const link of links) await handed(m, s, link);
  },
});
const handed = async (m, s, { from, reach, twist, agent, scopes, allowed, cost, ttl }) => {
  const parent = (from == "agent" && s.chain.at(-1)) || s.claims;
  const inside = reach == "within";
  const payload = {
    agent,
    scopes: picked((inside && parent.scopes) || vocabulary, scopes),
    ...(allowed && {
      allowedRoots: picked((inside && parent.allowedRoots) || roots, allowed),
    }),
    ...(cost !== undefined && {
      maxCost: inside ? Math.min(cost, parent.maxCost ?? cost) : cost,
    }),
    ...(ttl !== undefined && { expiresIn: ttl }),
  };
  const context = { ...s.context, ...twists[twist](s) };
  const bad =
    !agent.trim() || !payload.scopes.length || payload.maxCost < 0 || ttl <= 0;
  const deep = depth(parent.act) >= 4;
  const wider =
    (parent.scopes &&
      !payload.scopes.every((scope) => within(scope, parent.scopes))) ||
    (parent.allowedRoots &&
      payload.allowedRoots?.some((root) => !parent.allowedRoots.includes(root))) ||
    (parent.maxCost !== undefined && payload.maxCost > parent.maxCost);
  const expected = !s.context.principal
    ? 403
    : bad || s.ended || revoked(m, s)
    ? 400
    : twist != "own" || deep || wider
    ? 403
    : 200;
  const reply = await ask(s.root, "delegate.session.core", {
    payload,
    context,
    claims: parent,
  });
  assert.equal(reply.statusCode, expected);
  if (expected == 403 && twist == "own")
    met.add(
      wider
        ? "an agent that asked for more was refused"
        : "a fifth agent in a chain was refused"
    );
  if (reply.statusCode != 200) return;
  const token = read(reply.body.accessToken);
  assert.deepEqual(token.context, context);
  narrower(parent, token.claims);
  assert.ok(token.claims.exp <= Math.floor(Date.now() / 1000) + 15 * 60);
  if (depth(token.claims.act) == 4) met.add("a chain of four agents");
  s.chain = from == "agent" ? [...s.chain, token.claims] : [token.claims];
};

const change = command("change", {
  run: async (m, s, name) => {
    const scene = scenes[name];
    const member = s.principal?.root == principals[0].root;
    const expected = !s.context.principal
      ? 403
      : s.ended || revoked(m, s)
      ? 400
      : !member || name == "foreign"
      ? 403
      : scene.deleted
      ? 400
      : 202;
    const reply = await ask(s.root, "change-scene.session.core", {
      payload: { scene: scene.root },
      context: s.context,
      claims: s.claims,
    });
    assert.equal(reply.statusCode, expected);
    if (expected != 202) return;
    const { root, service, network } = scene.subject;
    const context = {
      ...s.context,
      node: { root, service, network },
      scene: ref(scene.root),
      group,
      domain: "node",
    };
    assert.deepEqual(reply.body.context, context);
    const token = read(reply.body.accessToken);
    assert.deepEqual(token.context, context);
    assert.ok(token.claims.exp <= s.claims.exp, "outlives its caller's token");
    Object.assign(s, { ...token, scene: scene.root });
  },
});

const terminate = command("terminate", {
  run: async (m, s) => {
    const reply = await ask(s.root, "terminate.session.core", { context: s.context });
    assert.equal(reply.statusCode, s.ended ? 400 : 202);
    assert.ok(!minted(reply), "a logout signed");
    if (s.ended) return;
    assert.deepEqual(
      reply.body._revoke.map(({ type }) => type),
      ["refresh"]
    );
    s.ended = true;
  },
});

// An account's password is changed: by nobody here, or from one of the
// sessions, which is then the one session the change does not put out.
const bump = command("bump", {
  run: async (m, _, account, by) => {
    const from = by !== undefined && m.sessions.length ? of(m, by).root : undefined;
    await r.store("core.account").write([
      {
        root: accounts[account].root,
        action: "set-password",
        payload: {
          password: "some-hashed-password",
          ...(from && { credentialVersionSession: from }),
        },
      },
    ]);
    m.credentials.set(accounts[account].root, {
      version: credential(m, accounts[account]).version + 1,
      by: from,
    });
  },
});

// Ninety days pass for a session that is still open.
const lapse = command("lapse", {
  check: (m, index) => !of(m, index).ended && !of(m, index).lapsed,
  run: async (m, s) => {
    await sessions.write([
      { root: s.root, action: "rotate-refresh", payload: { refreshExpires: past } },
    ]);
    s.lapsed = true;
  },
});

const index = fc.nat({ max: 2 });
// What is drawn most of the time, and what now and then: most delegations
// are ones a careful agent would ask for, so that chains grow deep.
const mostly = (usual, rare) =>
  fc.oneof(
    { weight: 8, arbitrary: fc.constantFrom(...usual) },
    { weight: 1, arbitrary: fc.constantFrom(...rare) }
  );
const asked = fc.record({
  from: mostly(["agent"], ["session"]),
  reach: fc.constantFrom("within", "within", "within", "any"),
  twist: mostly(["own"], ["key", "connection", "scene"]),
  agent: mostly(["agent:planner", "agent:worker"], [" "]),
  scopes: fc.oneof(
    { weight: 8, arbitrary: fc.array(fc.nat({ max: 9 }), { minLength: 1, maxLength: 3 }) },
    { weight: 1, arbitrary: fc.constant([]) }
  ),
  allowed: fc.option(fc.array(fc.nat({ max: 5 }), { maxLength: 2 }), { nil: undefined }),
  cost: mostly([undefined, 0, 3, 10], [-1]),
  ttl: mostly([undefined, 60, 300, 2000], [0]),
});
const links = fc.array(asked, { minLength: 1, maxLength: 6 });
const which = fc.oneof(
  fc.constantFrom("current", "current", "current", "forged", "garbage"),
  fc.record({ stale: fc.nat({ max: 19 }) })
);
const source = fc.constantFrom("cookie", "body");
// A command with what it is sent drawn. The first of those is the session it
// is for, and nothing for a command that is for none.
const drawn = (make, ...sent) => fc.tuple(...sent).map((args) => make(...args));
const none = fc.constant(undefined);

test("a session through any sequence of its commands: each is answered as the model says, and no session that ended or was put out is handed a token", async () => {
  await fc.assert(
    fc.property(
      fc.commands(
        [
          drawn(start, none, fc.constantFrom("ios", "api")),
          drawn(intrude, none),
          drawn(upgrade, index, fc.constantFrom(...Object.keys(upgrades))),
          drawn(access, index, fc.constantFrom(...Object.keys(twists), "own", "own", "own")),
          drawn(refresh, index, which, source),
          drawn(delegate, index, links),
          drawn(change, index, fc.constantFrom(...Object.keys(scenes))),
          drawn(terminate, index),
          drawn(bump, none, fc.nat({ max: 1 }), fc.option(index, { nil: undefined })),
          drawn(lapse, index),
        ],
        { size: "large", maxCommands: 40 }
      ),
      fc.constantFrom("ios", "browser", "api"),
      async (commands, platform) => {
        r.restore(seeded);
        const m = fresh();
        await start(undefined, platform).run(m);
        await fc.asyncModelRun(() => ({ model: m, real: r }), commands);
        // Afterwards every session is asked for every kind of token once more.
        for (let at = 0; at < m.sessions.length; at++)
          for (const last of [
            access(at, "own"),
            delegate(at, [
              { from: "session", reach: "any", twist: "own", agent: "agent:last", scopes: [0] },
            ]),
            change(at, "open"),
            refresh(at, "current", "body"),
          ])
            await last.run(m);
      }
    ),
    { seed: 4, numRuns: 300 }
  );
  assert.deepEqual(
    [
      "a session with an account was refused another",
      "a session put out was refused a token",
      "a used refresh token ended its session",
      "a chain of four agents",
      "a fifth agent in a chain was refused",
      "an agent that asked for more was refused",
    ].filter((what) => !met.has(what)),
    [],
    "the runs no longer meet"
  );
});

// What is sent at one moment, each for the session as it was before any of
// them: with the tokens and the context it had then.
const racers = {
  refresh: (s) => r.request("refresh.session.core", { token: s.refresh }),
  replay: (s, { stale }) =>
    r.request("refresh.session.core", { token: s.rotated.at(-1 - stale) }),
  upgrade: (s, { to }) =>
    r.request("upgrade.session.core", { payload: upgrades[to], context: s.context }),
  change: (s, { scene }) =>
    r.request("change-scene.session.core", {
      payload: { scene: scenes[scene].root },
      context: s.context,
      claims: s.claims,
    }),
  access: (s) =>
    r.request("access.session.core", { context: s.context, claims: s.claims }),
  delegate: (s) =>
    r.request("delegate.session.core", {
      payload: { agent: "agent:racer", scopes: ["item.shop:read"], maxCost: 1 },
      context: s.context,
      claims: s.claims,
    }),
  terminate: (s) => r.request("terminate.session.core", { context: s.context }),
  // The password of the session's account is changed, from this session or
  // from none here.
  bump: (s, { own }) =>
    r
      .store("core.account")
      .write([
        {
          root: accounts[0].root,
          action: "set-password",
          payload: {
            password: "some-hashed-password",
            ...(own && { credentialVersionSession: s.root }),
          },
        },
      ])
      .then(() => ({ statusCode: 204 })),
};
const racer = fc.constantFrom(
  { kind: "refresh" },
  { kind: "replay", stale: 0 },
  { kind: "replay", stale: 1 },
  { kind: "upgrade", to: "account" },
  { kind: "upgrade", to: "other-account" },
  { kind: "upgrade", to: "other-principal" },
  { kind: "change", scene: "open" },
  { kind: "change", scene: "next" },
  { kind: "access" },
  { kind: "delegate" },
  { kind: "terminate" },
  { kind: "bump" },
  { kind: "bump", own: true }
);
// How the session stands before the race: what it is upgraded with, and what
// happens to it last. Each has a principal, and has refreshed twice in
// between, so it has two used tokens.
const befores = {
  "signed-in": ["account"],
  "not-signed-in": ["principal"],
  "put-out": ["account", bump(undefined, 0, undefined)],
  ended: ["account", terminate(0)],
};

// Three at most: a command that loses the session's next number to another
// reads again and tries twice more, so with two others none runs out of
// tries, and every answer below is one the command decided.
test("up to three commands on one session at one moment, their reads and writes in every order the scheduler draws: a used refresh token ends the session, a logout is answered, and nothing is signed for a session that ended or was put out", { timeout: 30000 }, async () => {
  await fc.assert(
    fc.property(
      fc.scheduler(),
      fc.array(racer, { minLength: 2, maxLength: 3 }),
      fc.constantFrom(...Object.keys(befores), "signed-in", "not-signed-in"),
      async (scheduler, racing, how) => {
        r.restore(seeded);
        const m = fresh();
        const [to, ...last] = befores[how];
        for (const step of [
          start(undefined, "api"),
          upgrade(0, to),
          refresh(0, "current", "body"),
          refresh(0, "current", "body"),
          ...last,
        ])
          await step.run(m);
        const [s] = m.sessions;
        const before = await standing(s.root);

        // Every read and every write of the session and of the account waits
        // for the scheduler to let it go.
        const held = ["core.session", "core.account"].map((name) => r.store(name));
        for (const [at, store] of held.entries())
          for (const point of ["aggregate", "transaction"])
            store.before[point] = () =>
              scheduler.schedule(Promise.resolve(), `${at ? "account" : "session"} ${point}`);
        let replies;
        try {
          replies = await scheduler.waitFor(
            Promise.all(racing.map((one) => racers[one.kind](s, one)))
          );
        } finally {
          for (const store of held)
            for (const point of ["aggregate", "transaction"]) delete store.before[point];
        }
        replies.forEach(answered);

        const after = await standing(s.root);
        const replied = (kind) => replies.filter((_, at) => racing[at].kind == kind);
        const loggedOut = replied("terminate").some(({ statusCode }) => statusCode == 202);
        const reused = replied("replay").length > 0;
        // A session that was put out stays out, unless its account's password
        // is changed again from this very session in the race.
        const out =
          before.ended || (before.revoked && !racing.some(({ own }) => own));

        for (const [at, reply] of replies.entries()) {
          const { kind, to } = racing[at];
          assert.ok(
            [200, 202, 204, 400, 401, 403, 409].includes(reply.statusCode) ||
              // A refresh and a change of scene try their write once.
              (reply.statusCode == 412 && ["refresh", "change"].includes(kind)),
            `${kind} was answered ${reply.statusCode}`
          );
          if (minted(reply))
            assert.ok(!out, `${kind} signed for a session that had ended or was put out`);
          if (kind == "replay") {
            assert.equal(reply.statusCode, 401);
            assert.ok(after.state.terminated, "a used token left the session open");
            assert.ok(
              after.state.compromised || before.ended || loggedOut,
              "a used token left the session uncompromised"
            );
            met.add("a used refresh token ended its session in a race");
          }
          if (kind == "terminate") {
            // Answered 202, or the session had ended some other way first.
            const others = replied("terminate").filter(
              (other) => other != reply && other.statusCode == 202
            ).length;
            assert.ok(
              reply.statusCode == 202 ||
                (reply.statusCode == 400 && (before.ended || reused || others > 0)),
              `a logout was answered ${reply.statusCode}`
            );
            assert.ok(after.state.terminated);
          }
          if (kind == "delegate" && reply.statusCode == 200)
            narrower(s.claims, read(reply.body.accessToken).claims);
          if (kind == "upgrade" && reply.statusCode == 202 && upgrades[to].account)
            assert.deepEqual(after.state.account, upgrades[to].account);
        }
        // One refresh token is used once.
        const refreshed = replied("refresh").filter(minted);
        assert.ok(refreshed.length <= 1, "one refresh token was used twice");
        if (before.state.account)
          assert.deepEqual(
            [after.state.account, after.state.principal],
            [before.state.account, before.state.principal],
            "a session with an account changed it or its principal"
          );
        closed(s.root);
        assert.deepEqual(violations(sessions.events()), []);

        // Once all are answered the session is asked for each kind of token
        // again, with what it holds now: it is signed for only if it stands.
        const stands = !after.ended && !after.revoked;
        const { principal, account } = after.state;
        const own = {
          network,
          session: s.context.session,
          ...(principal && { principal }),
          ...(account && { account }),
        };
        const again = [
          await r.request("access.session.core", { context: own, claims: s.claims }),
          await racers.delegate({ ...s, context: own }),
          await racers.change({ ...s, context: own }, { scene: "open" }),
          await r.request("refresh.session.core", {
            token: refreshed[0]?.body._tokens[0].value ?? s.refresh,
          }),
        ].map(answered);
        assert.equal(minted(again[0]), stands);
        assert.ok(stands || !again.some(minted), "signed after the race");
      }
    ),
    { seed: 4, numRuns: 200 }
  );
  assert.ok(met.has("a used refresh token ended its session in a race"));
});
