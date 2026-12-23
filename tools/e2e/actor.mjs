// One person or program using a deployed network through its gateways, with
// the Bearer access token and cookies a browser would hold. State is kept
// between runs so a signed-in actor needs no new emailed code each time.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// What a response's Set-Cookie headers do to the cookies held. A cookie set
// empty or with a past expiry is removed, as a browser does.
export const applySetCookies = (cookies, headers, now = Date.now()) => {
  const next = { ...cookies };
  for (const header of headers) {
    const [pair, ...attributes] = header.split(";").map((part) => part.trim());
    const at = pair.indexOf("=");
    const name = pair.slice(0, at);
    const value = pair.slice(at + 1);
    const expires = attributes.find((a) => /^expires=/i.test(a));
    const expired = expires && Date.parse(expires.slice(8)) <= now;
    if (!value || expired) delete next[name];
    else next[name] = value;
  }
  return next;
};

// The claims of a token held under `name`, joined from its parts.
export const held = (cookies, name) => {
  let token = "";
  for (let i = 0; cookies[i ? `${name}.${i}` : name] !== undefined; i++)
    token += cookies[i ? `${name}.${i}` : name];
  return token || undefined;
};

const decode = (part) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
export const tokenHeader = (token) => decode(token.split(".")[0]);
export const tokenClaims = (token) => decode(token.split(".")[1]);

// With no `dir` the actor is held in memory only: nothing is read from disk
// or written to it. `timeout` is how long a request may take, in
// milliseconds.
export const actor = (
  name,
  { network, dir, fetchFn = fetch, timeout = 90000 } = {},
) => {
  const file = dir && path.join(dir, `${name}.json`);
  const state =
    file && fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, "utf8"))
      : { cookies: {}, notes: {} };

  const save = () => {
    if (!file) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  };

  // auth: undefined sends held cookies and the held Bearer access token when
  // present. { cookies } sends those instead, { bearer } or { basic } sends
  // that and no cookies, { none: true } nothing.
  const call = async (method, host, route, { body, auth = {} } = {}) => {
    const cookies = auth.cookies || state.cookies;
    const isDefault =
      !auth.cookies && !auth.bearer && !auth.basic && !auth.none;
    const sendsCookies = !auth.bearer && !auth.basic && !auth.none;
    const bearer =
      auth.bearer ?? (isDefault ? state.accessToken : undefined);
    const response = await fetchFn(`https://${host}.${network}${route}`, {
      method,
      headers: {
        ...(body && { "content-type": "application/json" }),
        ...(sendsCookies &&
          Object.keys(cookies).length && {
            cookie: Object.entries(cookies)
              .map(([key, value]) => `${key}=${value}`)
              .join("; "),
          }),
        ...(bearer && { authorization: `Bearer ${bearer}` }),
        ...(auth.basic && {
          authorization: `Basic ${Buffer.from(auth.basic).toString("base64")}`,
        }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeout),
    });
    // Apply response cookies as soon as headers arrive, even if the body later
    // stalls or times out. Only a request made as the actor updates its state.
    if (isDefault) {
      const nextCookies = applySetCookies(
        state.cookies,
        response.headers.getSetCookie(),
      );
      if (state.cookies.refresh && !nextCookies.refresh) {
        delete state.accessToken;
      }
      state.cookies = nextCookies;
      save();
    }
    const text = await response.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    if (
      isDefault &&
      parsed &&
      typeof parsed == "object" &&
      typeof parsed.accessToken == "string"
    ) {
      state.accessToken = parsed.accessToken;
      save();
    }
    // `cookies` are the ones this reply set, whoever they were kept by.
    return {
      status: response.status,
      body: parsed,
      cookies: applySetCookies({}, response.headers.getSetCookie()),
    };
  };

  return {
    name,
    state,
    save,
    token: (key = "access") =>
      key === "access"
        ? state.accessToken || held(state.cookies, "access")
        : held(state.cookies, key),
    context: () => {
      const token = state.accessToken || held(state.cookies, "access");
      return token ? tokenClaims(token).context : undefined;
    },
    // gateway is "<domain>.<service>", as in "session.core".
    // `idempotency` is a value a second try repeats, for a command that asks
    // for one.
    command: (gateway, command, payload = {}, { root, auth, idempotency } = {}) =>
      call("POST", `c.${gateway}`, `/${command}`, {
        body: {
          headers: {
            issued: new Date().toISOString(),
            ...(idempotency && { idempotency }),
          },
          payload,
          ...(root && { root }),
        },
        auth,
      }),
    // context is the one the views are scoped by, as in "session". Views shown
    // by the caller's groups have none.
    view: (context, name, { query, auth } = {}) =>
      call(
        "GET",
        context ? `v.${context}` : "v",
        `/${name}${query ? `?${new URLSearchParams(query)}` : ""}`,
        { auth },
      ),
    // gateway undefined is the network's root fact gateway.
    fact: (gateway, fact, { root, query, auth } = {}) =>
      call(
        "GET",
        gateway ? `f.${gateway}` : "f",
        `/${fact}${root ? `/${root}` : ""}${
          query ? `?${new URLSearchParams(query)}` : ""
        }`,
        { auth },
      ),
  };
};

// Where a network's actors are kept. The actors of each `--email` are kept
// apart, under a hash of the address and never the address itself. With no
// address they are kept in the network's own directory.
export const stateDir = (network, email, home = os.homedir()) =>
  path.join(
    home,
    ".blossm-e2e",
    network,
    ...(email
      ? [
          createHash("sha256")
            .update(email.toLowerCase())
            .digest("hex")
            .slice(0, 16),
        ]
      : []),
  );

// A run's tag is part of every address it signs in with, so a new run's
// people are ones the network has never seen. It is kept beside the actors.
// A new run forgets the actors of the one before and takes a new tag. A
// resumed run keeps both, and is a new run when there is none to resume.
export const begin = (dir, { resume } = {}) => {
  const file = path.join(dir, ".run");
  if (resume && fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // A directory holds the actors of an address, which are not this run's.
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
    if (entry.isFile()) fs.rmSync(path.join(dir, entry.name));
  const tag = randomBytes(3).toString("hex");
  fs.writeFileSync(file, tag, { mode: 0o600 });
  return tag;
};

// The address an actor signs in with: the given one, plus-addressed, so
// every actor's code arrives in the one inbox.
export const address = (email, tag, name) => {
  const [local, domain] = email.split("@");
  return `${local}+e2e-${tag}-${name}@${domain}`;
};

// What a step that cannot go on yet says. What it waits for comes from
// outside the run, so the run that made it is the one to go on with. An
// address is the exception: its actors are kept apart, so there is no run
// of theirs to go on with.
export const needs = (what, { resume = true } = {}) =>
  `needs ${what}${resume ? ". Then run again with --resume" : ""}`;
