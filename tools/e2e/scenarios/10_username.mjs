// Someone who creates an account with only a username and a password. A
// username is taken for good, so each run makes a new one.
import { randomBytes } from "node:crypto";

import { start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, wait } = world;
  const person = actor("username");
  const other = actor("username-other");
  const username = `e2e-${randomBytes(6).toString("hex")}`;
  const password = randomBytes(18).toString("base64url");

  let first;
  // The cookies of the session before it had an account.
  let before;
  await step("creates an account with a username and a password, in one answer", async () => {
    await start(world, person);
    before = { ...person.state.cookies };
    // Sent with a copy of the cookies, so what this answer sets is thrown
    // away: the person is left as a browser that never got it.
    const reply = await person.command(
      "account.core",
      "register",
      { username, password },
      { auth: { cookies: before } }
    );
    // Each run registers one account, and an address gets five in 15 minutes.
    if (reply.body?.info?.reason == "requests")
      wait("the registration limit for this address to reset, about 15 minutes");
    first = expect(reply, 202);
    check(
      first.context.account && first.context.principal,
      "no account in the context"
    );
    check(
      first.receipt.account.root == first.context.account.root,
      "the receipt names another account than the context"
    );
    check(!person.context().account, "the lost answer signed the person in");
  });

  await step("gets the same account by asking again after a lost answer", async () => {
    const { receipt } = expect(
      await person.command("account.core", "register", { username, password }),
      202
    );
    check(
      receipt.account.root == first.receipt.account.root &&
        receipt.principal.root == first.receipt.principal.root,
      "asking again made another account"
    );
    const held = person.context();
    check(
      held.account?.root == receipt.account.root &&
        held.principal?.root == receipt.principal.root,
      "the access token does not name the account"
    );
  });

  await step("holds the admin role over their own account", async () => {
    const roles = expect(await person.fact("principal.core", "roles"), 200);
    const account = person.context().account;
    check(
      roles.some(
        (role) => role.id == "AccountAdmin" && role.subject.root == account.root
      ),
      `roles are ${JSON.stringify(roles)}`
    );
  });

  await step("cannot create a second account from the same session, with the token from before the first either", async () => {
    for (const auth of [undefined, { cookies: before }]) {
      const { info } = expect(
        await person.command(
          "account.core",
          "register",
          { username: `e2e-${randomBytes(6).toString("hex")}`, password },
          { auth }
        ),
        409
      );
      check(info.reason == "session-has-account", `reason is ${info.reason}`);
    }
  });

  await step("cannot be given a username someone else has, in capitals either", async () => {
    await start(world, other);
    for (const taken of [username, username.toUpperCase()]) {
      const { info } = expect(
        await other.command("account.core", "register", {
          username: taken,
          password: randomBytes(18).toString("base64url"),
        }),
        409
      );
      check(info.reason == "username-unavailable", `reason is ${info.reason}`);
    }
    check(!other.context().account, "the refusal signed the other in");
  });

  await step("is refused a username with an @ in it, and one that is too short", async () => {
    for (const bad of [`e2e@${randomBytes(4).toString("hex")}`, "e2e1"]) {
      const { info } = expect(
        await other.command("account.core", "register", {
          username: bad,
          password,
        }),
        409
      );
      check(info.reason == "username-invalid", `reason is ${info.reason}`);
    }
  });

  await step("is refused a password shorter than 10 characters", async () => {
    const { info } = expect(
      await other.command("account.core", "register", {
        username: `e2e-${randomBytes(6).toString("hex")}`,
        password: "123456789",
      }),
      400
    );
    check(info.reason == "password_length", `reason is ${info.reason}`);
  });
};
