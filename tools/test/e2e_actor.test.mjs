import { test } from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  actor,
  address,
  applySetCookies,
  begin,
  held,
  needs,
  stateDir,
} from "../e2e/actor.mjs";

test("a token set in parts is held whole, and cleared part by part", () => {
  const set = applySetCookies({ other: "kept" }, [
    "access=aaa; Domain=some.network; Path=/; Expires=Thu, 04 Mar 2027 20:48:13 GMT; HttpOnly",
    "access.1=bbb; Domain=some.network; Path=/; Expires=Thu, 04 Mar 2027 20:48:13 GMT",
  ]);
  assert.equal(held(set, "access"), "aaabbb");

  const cleared = applySetCookies(set, [
    "access=; Domain=some.network; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    "access.1=; Domain=some.network; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ]);
  assert.deepEqual(cleared, { other: "kept" });
  assert.equal(held(cleared, "access"), undefined);
});

test("a value that contains an equals sign is kept whole", () => {
  assert.equal(held(applySetCookies({}, ["challenge=a=b=; Path=/"]), "challenge"), "a=b=");
});

test("a new run forgets the last run's actors and takes a new tag, and a resumed run keeps both", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-begin-"));
  const write = (name, state) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(state));

  // The actors of an address, kept in a directory of their own.
  const other = path.join(dir, "0123456789abcdef");
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "alice.json"), "{}");

  const first = begin(dir);
  assert.match(first, /^[0-9a-f]{6}$/);
  write("alice.json", { cookies: { access: "some-token" }, notes: { node: "some-node" } });

  assert.equal(begin(dir, { resume: true }), first);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".run", "0123456789abcdef", "alice.json"]);

  const second = begin(dir);
  assert.notEqual(second, first);
  assert.deepEqual(fs.readdirSync(dir).sort(), [".run", "0123456789abcdef"]);
  assert.deepEqual(fs.readdirSync(other), ["alice.json"]);
});

test("a run with nothing to resume is a new run", () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "e2e-begin-")), "missing");
  const tag = begin(dir, { resume: true });
  assert.equal(fs.readFileSync(path.join(dir, ".run"), "utf8"), tag);
});

test("an actor's address carries the run's tag, in the one inbox", () => {
  assert.equal(
    address("someone@example.com", "abc123", "alice"),
    "someone+e2e-abc123-alice@example.com"
  );
});

test("a step that waits says how to go on with the same run", () => {
  assert.match(needs("a DNS record"), /^needs a DNS record\. .*--resume/);
  // Another address has actors of its own, and no run of theirs to go on with.
  assert.equal(needs("an address", { resume: false }), "needs an address");
});

test("each address has its own actors, in a directory that does not spell it", () => {
  const home = "/some/home";
  const network = path.join(home, ".blossm-e2e", "some.network");
  const dir = stateDir("some.network", "Someone@example.com", home);

  assert.equal(path.dirname(dir), network);
  assert.match(path.basename(dir), /^[0-9a-f]{16}$/);
  assert.equal(stateDir("some.network", "someone@example.com", home), dir);
  assert.notEqual(stateDir("some.network", "someone+2@example.com", home), dir);
  // With no address, the network's own directory, as before.
  assert.equal(stateDir("some.network", undefined, home), network);
});

test("actor stores Bearer accessToken from JSON responses and sends it on subsequent calls", async () => {
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, headers: opts.headers });
    const body =
      seen.length === 1
        ? JSON.stringify({ accessToken: "tok-1", expiresIn: 900, tokenType: "Bearer" })
        : JSON.stringify({ ok: true });
    return {
      status: 200,
      headers: {
        getSetCookie: () =>
          seen.length === 1
            ? ["refresh=s_1_secret; HttpOnly; Secure; SameSite=Strict"]
            : [],
      },
      text: async () => body,
    };
  };
  const a = actor("alice", { network: "some.network", fetchFn: fakeFetch });
  await a.command("session.core", "start", {});
  assert.equal(a.token("access"), "tok-1");
  assert.equal(a.token("refresh"), "s_1_secret");

  await a.view("session", "sessions");
  assert.equal(seen[1].headers.authorization, "Bearer tok-1");
  assert.match(seen[1].headers.cookie, /refresh=s_1_secret/);
});
