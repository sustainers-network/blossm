// One person or program using a deployed network through its gateways, with
// the cookies a browser would hold. State is kept between runs so a signed-in
// actor needs no new emailed code each time.
import { createHash } from "node:crypto";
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

export const actor = (name, { network, dir, fetchFn = fetch } = {}) => {
  const file = path.join(dir, `${name}.json`);
  const state = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : { cookies: {}, notes: {} };

  const save = () => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify(state), { mode: 0o600 });
  };

  // auth: undefined sends the cookies held. { cookies } sends those instead,
  // { bearer } or { basic } sends that and no cookies, { none: true } nothing.
  const call = async (method, host, route, { body, auth = {} } = {}) => {
    const cookies = auth.cookies || state.cookies;
    const sendsCookies = !auth.bearer && !auth.basic && !auth.none;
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
        ...(auth.bearer && { authorization: `Bearer ${auth.bearer}` }),
        ...(auth.basic && {
          authorization: `Basic ${Buffer.from(auth.basic).toString("base64")}`,
        }),
      },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(90000),
    });
    // Only a request made as the actor changes what the actor holds.
    if (sendsCookies && !auth.cookies) {
      state.cookies = applySetCookies(
        state.cookies,
        response.headers.getSetCookie()
      );
      save();
    }
    const text = await response.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: keep the text.
    }
    return { status: response.status, body: parsed };
  };

  return {
    name,
    state,
    save,
    token: (key = "access") => held(state.cookies, key),
    context: () => {
      const token = held(state.cookies, "access");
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
        { auth }
      ),
    // gateway undefined is the network's root fact gateway.
    fact: (gateway, fact, { root, query, auth } = {}) =>
      call(
        "GET",
        gateway ? `f.${gateway}` : "f",
        `/${fact}${root ? `/${root}` : ""}${
          query ? `?${new URLSearchParams(query)}` : ""
        }`,
        { auth }
      ),
  };
};

// Where a network's actors are kept. An account belongs to the inbox it was
// made with, so the actors of each `--email` are kept apart, under a hash of
// the address and never the address itself. With no address they are kept in
// the network's own directory.
export const stateDir = (network, email, home = os.homedir()) =>
  path.join(
    home,
    ".blossm-e2e",
    network,
    ...(email
      ? [createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 16)]
      : [])
  );

// A fresh start. An account keeps its password for good, so the actor keeps
// it too: without it the account could never be signed in to again.
export const forget = (dir) => {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    // A directory holds the actors of an address, which are not this run's.
    if (!entry.isFile()) continue;
    const file = path.join(dir, entry.name);
    const { password } = JSON.parse(fs.readFileSync(file, "utf8")).notes || {};
    if (password)
      fs.writeFileSync(
        file,
        JSON.stringify({ cookies: {}, notes: { password } }),
        { mode: 0o600 }
      );
    else fs.rmSync(file);
  }
};
