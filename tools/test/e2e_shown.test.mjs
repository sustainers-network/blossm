import test from "node:test";
import assert from "node:assert/strict";
import { shown } from "../e2e/shown.mjs";

test("a failed step prints nothing of the answer that signs someone in", () => {
  const out = shown({
    root: "some-root",
    secret: "some-secret",
    uri: "otpauth://totp/x?secret=some-embedded",
    link: "otpauth://totp/x?secret=some-other-embedded",
    recoveryCodes: ["some-recovery-code"],
    codes: ["some-listed-code"],
    code: "123456",
    password: "some-password",
    nested: { accessToken: "some-token", cookies: ["access=some-cookie"] },
  });
  for (const kept of ["some-root"]) assert.ok(out.includes(kept), kept);
  assert.ok(
    !/some-(secret|embedded|other|recovery|listed|password|token|cookie)|123456/.test(
      out
    ),
    out
  );
});

test("a failed step still prints what the refusal was", () => {
  const out = shown({
    statusCode: 401,
    code: "InvalidCredentials",
    message: "kept",
    info: { reason: "why" },
  });
  for (const kept of ["401", "InvalidCredentials", "kept", "why"])
    assert.ok(out.includes(kept), kept);
});

test("a code that is not an error's name is not printed, though it is a plain word", () => {
  for (const code of ["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmn", "Secret", "invalidcredentials", ["Forbidden"], 401]) {
    const out = shown({ statusCode: 500, code, nested: { code } });
    assert.ok(out.includes("500") && out.includes("(not shown)"), out);
    assert.ok(!out.includes(String(code)), out);
  }
});

// Loading the runner plays every scenario against the deployed network.
test("no tool test loads the e2e runner", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const here = new URL(".", import.meta.url);
  const loads = /from\s+"[^"]*e2e\/run\.mjs"|import\(\s*"[^"]*e2e\/run\.mjs"/;
  for (const file of readdirSync(here).filter((f) => f.endsWith(".mjs")))
    assert.ok(!loads.test(readFileSync(new URL(file, here), "utf8")), file);
});
