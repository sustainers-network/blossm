import { test } from "node:test";
import assert from "node:assert/strict";

import { applySetCookies, held } from "../e2e/actor.mjs";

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
