// Someone with an account by email: signing in, what they hold, and that a
// password is no part of it.
import { randomBytes } from "node:crypto";

import { save, signedIn, start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, ask, emailFor } = world;
  const alice = actor("alice");

  if (await signedIn(alice)) {
    await step("is still signed in from the run being resumed", async () => {});
  } else {
    await step("starts a session and asks to sign in", async () => {
      await start(world, alice);
      await save(world, alice);
      check(alice.token("challenge"), "no challenge cookie was set");
    });

    await step("is refused a wrong code and keeps both tokens", async () => {
      const { info } = expect(
        await alice.command("challenge.core", "answer", { code: "000000" }),
        409
      );
      check(info.reason == "wrong", `reason is ${info.reason}`);
      check(alice.token(), "the session token was removed");
      check(alice.token("challenge"), "the challenge token was removed");
    });

    let code;
    await step("signs in with the code mailed to them, in one answer", async () => {
      // Asked for only when a challenge is held: a refused sign-in mailed nothing.
      check(alice.token("challenge"), "no code was mailed: the sign-in was refused");
      code = await ask("Code mailed to Alice's configured test address:");
      // Sent with a copy of the cookies, so what this answer sets is thrown
      // away: Alice is left as a browser that never got it.
      const { context } = expect(
        await alice.command(
          "challenge.core",
          "answer",
          { code },
          { auth: { cookies: { ...alice.state.cookies } } }
        ),
        202
      );
      check(context.account && context.principal, "no account in the context");
      check(alice.token("challenge"), "the challenge token was removed");
      check(!alice.context().account, "the lost answer signed Alice in");
    });

    await step("gets the same sign-in by sending the code again after a lost answer", async () => {
      const { context } = expect(
        await alice.command("challenge.core", "answer", { code }),
        202
      );
      check(context.account && context.principal, "no account in the context");
      const held = alice.context();
      check(
        held.account?.root == context.account.root &&
          held.principal?.root == context.principal.root,
        "the access token does not name the account"
      );
      check(!alice.token("challenge"), "the challenge token was kept");
    });

    await step("cannot answer once the challenge cookie is cleared", async () => {
      expect(
        await alice.command("challenge.core", "answer", { code: "000000" }),
        401
      );
      check(alice.token(), "the session token was removed");
    });
  }

  await step("holds the admin role over their own account", async () => {
    const roles = expect(await alice.fact("principal.core", "roles"), 200);
    const account = alice.context().account;
    check(
      roles.some(
        (role) => role.id == "AccountAdmin" && role.subject.root == account.root
      ),
      `roles are ${JSON.stringify(roles)}`
    );
  });

  await step("can list the groups they are in", async () => {
    const groups = expect(await alice.fact("principal.core", "groups"), 200);
    check(Array.isArray(groups), `groups is ${JSON.stringify(groups)}`);
  });

  await step("cannot send a password with the email", async () => {
    const asker = actor("alice-asking-again");
    await start(world, asker);
    const { info } = expect(
      await asker.command("session.core", "save", {
        email: emailFor("alice"),
        password: randomBytes(18).toString("base64url"),
      }),
      400
    );
    check(info.reason == "sign-in-form", `reason is ${info.reason}`);
    check(!asker.token("challenge"), "a challenge was issued anyway");
  });

  await step("has no password to set: the account has no username", async () => {
    const { info } = expect(
      await alice.command("account.core", "set-password", {
        currentPassword: randomBytes(18).toString("base64url"),
        password: randomBytes(18).toString("base64url"),
      }),
      400
    );
    check(info.reason == "no-username", `reason is ${info.reason}`);
  });
};
