import { test } from "node:test";
import assert from "node:assert/strict";

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { applySetCookies, forget, held } from "../e2e/actor.mjs";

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

test("a fresh start drops sessions and keeps a password that was set", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-forget-"));
  const write = (name, state) =>
    fs.writeFileSync(path.join(dir, name), JSON.stringify(state));
  write("alice.json", {
    cookies: { access: "some-token" },
    notes: { password: "some-password", node: "some-node" },
  });
  write("visitor.json", { cookies: { access: "some-token" }, notes: {} });

  forget(dir);
  forget(path.join(dir, "missing"));

  assert.deepEqual(fs.readdirSync(dir), ["alice.json"]);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(dir, "alice.json"), "utf8")),
    { cookies: {}, notes: { password: "some-password" } }
  );
});
