// Someone who creates an account with only a username and a password, and
// signs in to it again. A username is taken for good, so each run makes a new
// one. They then add an email to it, sign in with that, and replace a
// forgotten password through it, and last turn on a second proof, sign in
// with both and turn it off. An address is an account's for good too, so
// each run adds a new plus-address of the inbox given with --email. Those
// steps come last: without an inbox, everything before them still runs.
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

  const signIn = (who, sent, options) =>
    who.command("session.core", "save", sent, options);
  // Whether a reply signed its session in to the account made above.
  const signedIn = (body) =>
    body.receipt.account.root == first.receipt.account.root &&
    body.context.account?.root == first.receipt.account.root &&
    body.context.principal?.root == first.context.principal.root;

  await step("ends the session, and signs in to a new one with the username and password, in one answer", async () => {
    expect(await person.command("session.core", "terminate"), 200, 202, 204);
    await start(world, person);
    before = { ...person.state.cookies };
    // The answer is thrown away, as above, and the username is in capitals.
    const body = expect(
      await signIn(
        person,
        { username: username.toUpperCase(), password },
        { auth: { cookies: before } }
      ),
      202
    );
    check(signedIn(body), "the answer does not name the account");
    check(!body.receipt.challenge, "a challenge was issued for a password");
    check(!person.context().account, "the lost answer signed the person in");
  });

  await step("is signed in by sending the same again after the lost answer", async () => {
    const body = expect(await signIn(person, { username, password }), 202);
    check(signedIn(body), "the answer does not name the account");
    const account = person.context().account;
    check(
      account?.root == first.receipt.account.root,
      "the access token does not name the account"
    );
    const roles = expect(await person.fact("principal.core", "roles"), 200);
    check(
      roles.some(
        (role) => role.id == "AccountAdmin" && role.subject.root == account.root
      ),
      `roles are ${JSON.stringify(roles)}`
    );
  });

  await step("is refused a wrong password and a username nobody has in the same words", async () => {
    await start(world, other);
    const wrong = expect(
      await signIn(other, {
        username,
        password: randomBytes(18).toString("base64url"),
      }),
      400
    );
    const unknown = expect(
      await signIn(other, {
        username: `e2e-${randomBytes(6).toString("hex")}`,
        password,
      }),
      400
    );
    check(wrong.info.reason == "credentials", `reason is ${wrong.info.reason}`);
    check(
      JSON.stringify(wrong) == JSON.stringify(unknown),
      "the two refusals differ"
    );
    check(!other.context().account, "a refusal signed the other in");
  });

  await step("is refused a username with no password, and one sent with an email", async () => {
    for (const sent of [
      { username },
      { username, password, email: "someone@example.com" },
    ]) {
      const { info } = expect(await signIn(other, sent), 400);
      check(info.reason == "sign-in-form", `reason is ${info.reason}`);
    }
  });

  await step("replaces the password: the old one stops working and the new one signs in", async () => {
    const replaced = randomBytes(18).toString("base64url");
    expect(
      await person.command("account.core", "set-password", {
        password: replaced,
      }),
      202
    );
    const later = actor("username-later");
    await start(world, later);
    const { info } = expect(await signIn(later, { username, password }), 400);
    check(info.reason == "credentials", `reason is ${info.reason}`);
    const body = expect(
      await signIn(later, { username, password: replaced }),
      202
    );
    check(signedIn(body), "the answer does not name the account");
  });

  // What asking to recover a password is answered, with the challenge's own
  // root left out: every challenge has one of its own.
  const recovery = ({ receipt: { challenge }, ...body }) =>
    JSON.stringify({ ...body, challenge: { ...challenge, root: undefined } });
  const recover = (who, newPassword) =>
    who.command("account.core", "recover-password", { username, newPassword });
  let withoutEmail;

  await step("asks to recover the password of an account with no email, is answered as for any username, and no code answers it", async () => {
    const lost = actor("username-lost");
    await start(world, lost);
    const body = expect(
      await recover(lost, randomBytes(18).toString("base64url")),
      202
    );
    withoutEmail = recovery(body);
    check(
      body.message == "If this account has a recovery email, a code was sent.",
      `message is ${body.message}`
    );
    check(lost.token("challenge"), "no challenge cookie was set");
    const unknown = expect(
      await other.command("account.core", "recover-password", {
        username: `e2e-${randomBytes(6).toString("hex")}`,
        newPassword: randomBytes(18).toString("base64url"),
      }),
      202
    );
    check(
      recovery(unknown) == withoutEmail,
      "a username nobody has is answered differently"
    );
    const { info } = expect(
      await lost.command("challenge.core", "answer", { code: "000000" }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    check(!lost.context().account, "the refusal signed the person in");
  });

  await step("is refused a new password shorter than 10 characters when recovering", async () => {
    const { info } = expect(await recover(other, "123456789"), 400);
    check(info.reason == "password_length", `reason is ${info.reason}`);
  });

  await step("is refused a second proof while the account has no email, and turning it off when it is off does nothing", async () => {
    const { info } = expect(
      await person.command("account.core", "enable-email-factor"),
      409
    );
    check(info.reason == "no-email", `reason is ${info.reason}`);
    // Whatever is sent as the password: it is not compared.
    expect(
      await person.command("account.core", "disable-two-factor", {
        password: randomBytes(18).toString("base64url"),
      }),
      204
    );
  });

  // A new address each run: one that was added stays that account's.
  let email;
  await step("asks to add an email, and is mailed a code", async () => {
    email = world.emailFor(`username-${randomBytes(4).toString("hex")}`);
    const { receipt } = expect(
      await person.command("account.core", "add-email", { email }),
      202
    );
    check(receipt.challenge.root, "no challenge in the receipt");
    check(person.token("challenge"), "no challenge cookie was set");
  });

  await step("answers the code, and the address is then the account's", async () => {
    const code = await world.ask(
      "Code mailed to the username account's new test address:"
    );
    const body = expect(
      await person.command("challenge.core", "answer", { code }),
      202
    );
    check(!body?.receipt?.account, "the answer named an account");
    check(
      person.context().account?.root == first.receipt.account.root,
      "the session lost its account"
    );
    // Asked for again, there is nothing to do.
    expect(await person.command("account.core", "add-email", { email }), 204);
  });

  await step("is refused a second address", async () => {
    const { info } = expect(
      await person.command("account.core", "add-email", {
        email: world.emailFor(`username-${randomBytes(4).toString("hex")}`),
      }),
      409
    );
    check(info.reason == "account-has-email", `reason is ${info.reason}`);
  });

  await step("signs in to the same account from a new session with a code mailed to that address", async () => {
    const mailed = actor("username-mailed");
    await start(world, mailed);
    const { receipt } = expect(
      await mailed.command("session.core", "save", { email }),
      202
    );
    check(!receipt.account, "an account was named before the code was answered");
    const code = await world.ask(
      "Sign-in code mailed to the username account's test address:"
    );
    const { context } = expect(
      await mailed.command("challenge.core", "answer", { code }),
      202
    );
    check(
      context.account?.root == first.receipt.account.root &&
        context.principal?.root == first.context.principal.root,
      "the code signed in to another account"
    );
  });

  // The session the recovery signs in, and the password it sets.
  const forgot = actor("username-forgot");
  const recovered = randomBytes(18).toString("base64url");
  await step("recovers the password with a code mailed to that address, answered as before the address was added, and is signed in", async () => {
    await start(world, forgot);
    const body = expect(await recover(forgot, recovered), 202);
    check(
      recovery(body) == withoutEmail,
      "an account with an email is answered differently from one without"
    );
    const code = await world.ask(
      "Recovery code mailed to the username account's test address:"
    );
    const { context } = expect(
      await forgot.command("challenge.core", "answer", { code }),
      202
    );
    check(
      context.account?.root == first.receipt.account.root,
      "the code signed in to another account"
    );
    check(
      forgot.context().account?.root == first.receipt.account.root,
      "the access token does not name the account"
    );
  });

  await step("turns on a second proof with a code mailed to that address", async () => {
    const { receipt } = expect(
      await forgot.command("account.core", "enable-email-factor"),
      202
    );
    check(receipt.challenge.root, "no challenge in the receipt");
    const code = await world.ask(
      "Code to turn on two-step sign-in, mailed to the username account's test address:"
    );
    expect(await forgot.command("challenge.core", "answer", { code }), 202);
    const { info } = expect(
      await forgot.command("account.core", "enable-email-factor"),
      409
    );
    check(info.reason == "two-factor-enabled", `reason is ${info.reason}`);
  });

  await step("is not signed in by the password alone, and is by the code mailed after it", async () => {
    const both = actor("username-both");
    await start(world, both);
    const first = expect(
      await signIn(both, { username, password: recovered }),
      202
    );
    check(first.required?.method == "email", "no mailed code was asked for");
    check(!first.context && !first.receipt.account, "the password alone named the account");
    check(!both.context().account, "the password alone signed the session in");
    // Sent again, as after a lost answer: the same challenge, and no new code.
    const again = expect(
      await signIn(both, { username, password: recovered }),
      202
    );
    check(
      again.receipt.challenge.root == first.receipt.challenge.root,
      "sending the password again made another challenge"
    );
    const code = await world.ask(
      "Second-step sign-in code mailed to the username account's test address:"
    );
    const { context } = expect(
      await both.command("challenge.core", "answer", { code }),
      202
    );
    check(
      context.account?.root == forgot.context().account.root &&
        both.context().account?.root == context.account.root,
      "the two proofs did not sign in to the account"
    );
  });

  await step("is not signed in by a mailed code alone, and is by the password after it", async () => {
    const both = actor("username-both-mailed");
    await start(world, both);
    expect(await signIn(both, { email }), 202);
    const code = await world.ask(
      "Sign-in code mailed to the username account's test address:"
    );
    const first = expect(
      await both.command("challenge.core", "answer", { code }),
      202
    );
    check(first.required?.method == "password", "no password was asked for");
    check(!both.context().account, "the code alone signed the session in");
    const { info } = expect(
      await both.command("challenge.core", "answer", {
        password: randomBytes(18).toString("base64url"),
      }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    expect(
      await both.command("challenge.core", "answer", { password: recovered }),
      202
    );
    check(
      both.context().account?.root == forgot.context().account.root,
      "the two proofs did not sign in to the account"
    );
  });

  await step("turns the second proof off with the password, and the password alone then signs in", async () => {
    const { info } = expect(
      await forgot.command("account.core", "disable-two-factor", {
        password: randomBytes(18).toString("base64url"),
      }),
      400
    );
    check(info.reason == "password", `reason is ${info.reason}`);
    expect(
      await forgot.command("account.core", "disable-two-factor", {
        password: recovered,
      }),
      202
    );
    const alone = actor("username-alone");
    await start(world, alone);
    const body = expect(
      await signIn(alone, { username, password: recovered }),
      202
    );
    check(!body.required && body.context.account, "a second proof was still asked for");
  });
};
