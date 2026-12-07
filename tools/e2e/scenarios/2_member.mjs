// Someone with an account: signing in, what they hold, and their password.
import { randomBytes } from "node:crypto";

import { save, signedIn, start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, ask, emailFor, wait } = world;
  const alice = actor("alice");

  if (await signedIn(alice)) {
    await step("is still signed in from an earlier run", async () => {});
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

  await step("sets a password once, and only once", async () => {
    if (!alice.state.notes.password) {
      const password = randomBytes(18).toString("base64url");
      expect(
        await alice.command("account.core", "set-password", { password }),
        200,
        202,
        204
      );
      alice.state.notes.password = password;
      alice.save();
    }
    const { info } = expect(
      await alice.command("account.core", "set-password", {
        password: randomBytes(18).toString("base64url"),
      }),
      400
    );
    check(info.reason == "password_already_set", `reason is ${info.reason}`);
  });

  await step("cannot be signed in to without that password", async () => {
    const stranger = actor("alice-without-password");
    await start(world, stranger);
    const refused = await stranger.command("session.core", "save", {
      email: emailFor("alice"),
    });
    if (refused.body?.info?.reason == "requests")
      wait("the sign-in limit for this address to reset, about 15 minutes");
    expect(refused, 400);
    check(!stranger.token("challenge"), "a challenge was issued anyway");
  });
};
