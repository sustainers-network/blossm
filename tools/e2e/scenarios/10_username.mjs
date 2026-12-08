// Someone who creates an account with only a username and a password, and
// signs in to it again. A username is taken for good, so each run makes a new
// one. They set up an authenticator app as a second proof, sign in with its
// codes and with a recovery code, and turn it off, all with no mail. They
// then add an email to an account, sign in with that, and replace a
// forgotten password through it, and last turn on a second proof, sign in
// with both and turn it off. An address is an account's for good too, so
// each run adds a new plus-address of the inbox given with --email. Those
// steps come last: without an inbox, everything before them still runs.
//
// Three accounts are made, each from a session of its own, because of one
// limit: `challenge.password` counts every password sent for a username,
// right or wrong, and refuses the sixth from one address within 15 minutes
// (409, `reason: requests`). The runner is one address, so no username here
// may be sent more than five passwords. Count them again when a step is
// added or changed; a password that answers a second challenge
// (`challenge.answer`) is not one of these.
//
//   The first account, 5: the sign-in whose answer is lost, the same again,
//   a wrong password, the old password after it was replaced, the new one.
//   The app's account, 5: the password alone before the app is on, the
//   password before the app's code, the same again, the session that sends
//   a used code and then a recovery code, the session that sends used
//   recovery codes.
//   The mail's account, 4: the password alone after its app is turned off,
//   the password before the mailed code, the same again, the password
//   alone after the second proof is turned off.
//
// A username nobody has is sent one password, and counts apart. Registering
// is limited too, to five new accounts from one address in 15 minutes: this
// makes three.
import { createHmac, randomBytes } from "node:crypto";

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
  // Whether a reply signed its session in to an account: the one made
  // above, unless another is given.
  const signedIn = (
    body,
    to = {
      root: first.receipt.account.root,
      principal: first.context.principal.root,
    }
  ) =>
    body.receipt.account.root == to.root &&
    body.context.account?.root == to.root &&
    body.context.principal?.root == to.principal;
  // Another username account, registered from a session of its own and
  // signed in there: a username is sent five passwords at most, see the top.
  const another = async (name) => {
    const who = actor(name);
    await start(world, who);
    const made = {
      who,
      username: `e2e-${randomBytes(6).toString("hex")}`,
      password: randomBytes(18).toString("base64url"),
    };
    const reply = await who.command("account.core", "register", {
      username: made.username,
      password: made.password,
    });
    if (reply.body?.info?.reason == "requests")
      wait("the registration limit for this address to reset, about 15 minutes");
    const { receipt } = expect(reply, 202);
    return {
      ...made,
      root: receipt.account.root,
      principal: receipt.principal.root,
    };
  };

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

  // The password the account has from the next step on.
  const replaced = randomBytes(18).toString("base64url");
  await step("replaces the password: the old one stops working and the new one signs in", async () => {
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
  const recover = (who, newPassword, of = username) =>
    who.command("account.core", "recover-password", {
      username: of,
      newPassword,
    });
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

  // An authenticator app: it keeps the secret it is given, and shows the
  // code of a 30 second step (RFC 6238). The account takes one code for a
  // step and none for an earlier one, so the app here shows the code of the
  // step after the last it gave, and waits when that step is still more
  // than one away.
  const authenticator = (secret) => {
    const key = Buffer.from(
      [...secret]
        .map((letter) =>
          "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"
            .indexOf(letter)
            .toString(2)
            .padStart(5, "0")
        )
        .join("")
        .match(/.{8}/g)
        .map((byte) => parseInt(byte, 2))
    );
    const current = () => Math.floor(Date.now() / 30000);
    let given = 0;
    return async () => {
      const shown = Math.max(given + 1, current());
      while (shown > current() + 1)
        await new Promise((go) => setTimeout(go, 1000));
      given = shown;
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(BigInt(shown));
      const mac = createHmac("sha1", key).update(counter).digest();
      const at = mac[19] & 15;
      return String((mac.readUInt32BE(at) & 0x7fffffff) % 1e6).padStart(6, "0");
    };
  };
  // A new session that has sent an account's password, and what it was
  // answered. Each is one of the five passwords its username is sent.
  const proved = async (name, { username, password }) => {
    const who = actor(name);
    await start(world, who);
    const body = expect(await signIn(who, { username, password }), 202);
    return { who, body };
  };
  // An app set up for an account by its own session: the app, and the
  // recovery codes as they were answered.
  const enrol = async ({ who }) => {
    const { secret } = expect(
      await who.command("account.core", "begin-authenticator"),
      202
    );
    const app = authenticator(secret);
    const { recoveryCodes } = expect(
      await who.command("account.core", "confirm-authenticator", {
        code: await app(),
      }),
      202
    );
    return { app, recoveryCodes };
  };
  // The account the app is set up for, its app, and the recovery codes it
  // has, as they were answered.
  let owner;
  let app;
  let recoveryCodes;

  await step("sets up an authenticator app: the secret is answered once, and nothing is on until a code made from it is sent", async () => {
    owner = await another("username-app-owner");
    const person = owner.who;
    const { username } = owner;
    const early = expect(
      await person.command("account.core", "confirm-authenticator", {
        code: "123456",
      }),
      409
    );
    check(
      early.info.reason == "no-authenticator",
      `reason is ${early.info.reason}`
    );
    const { secret, uri } = expect(
      await person.command("account.core", "begin-authenticator"),
      202
    );
    check(/^[A-Z2-7]{32}$/.test(secret), "the secret is not base32");
    check(
      uri.startsWith("otpauth://totp/") &&
        uri.includes(`:${username}?secret=${secret}&`) &&
        !uri.includes("@"),
      "the link does not name the username and the secret, or names an address"
    );
    app = authenticator(secret);
    const { info } = expect(
      await person.command("account.core", "confirm-authenticator", {
        code: "some-code",
      }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    // Not on yet: the password alone still signs in.
    const { body } = await proved("username-before-app", owner);
    check(
      !body.required && signedIn(body, owner),
      "a second proof was asked for early"
    );

    const confirmed = expect(
      await person.command("account.core", "confirm-authenticator", {
        code: await app(),
      }),
      202
    );
    recoveryCodes = confirmed.recoveryCodes;
    check(
      recoveryCodes?.length == 10 &&
        new Set(recoveryCodes).size == 10 &&
        recoveryCodes.every((code) => /^[0-9a-f]{32}$/.test(code)),
      "ten recovery codes were not answered"
    );
    const again = expect(
      await person.command("account.core", "begin-authenticator"),
      409
    );
    check(
      again.info.reason == "two-factor-enabled",
      `reason is ${again.info.reason}`
    );
  });

  // The code that last signed someone in.
  let used;
  await step("is not signed in by the password alone, and is by the app's code after it, with no mail", async () => {
    const { who, body } = await proved("username-app", owner);
    check(body.required?.method == "app", "no code of the app was asked for");
    check(
      !body.context && !body.receipt.account,
      "the password alone named the account"
    );
    check(!who.context().account, "the password alone signed the session in");
    // Sent again, as after a lost answer: the same challenge.
    const again = expect(
      await signIn(who, {
        username: owner.username,
        password: owner.password,
      }),
      202
    );
    check(
      again.receipt.challenge.root == body.receipt.challenge.root,
      "sending the password again made another challenge"
    );
    const wrong = expect(
      await who.command("challenge.core", "answer", { code: "some-code" }),
      409
    );
    check(wrong.info.reason == "wrong", `reason is ${wrong.info.reason}`);
    used = await app();
    const { context } = expect(
      await who.command("challenge.core", "answer", { code: used }),
      202
    );
    check(
      context.account?.root == owner.root &&
        who.context().account?.root == context.account.root,
      "the two proofs did not sign in to the account"
    );
  });

  // A session that sent the password and has not yet answered its second
  // challenge. A challenge takes five wrong answers and lasts three
  // minutes, so one such session serves the steps below that send a code
  // the account refuses, and the username is sent no password for each.
  let waiting;
  await step("is refused the same code of the app a second time, from another session", async () => {
    waiting = await proved("username-app-replay", owner);
    const { who, body } = waiting;
    check(body.required?.method == "app", "no code of the app was asked for");
    const { info } = expect(
      await who.command("challenge.core", "answer", { code: used }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    check(!who.context().account, "a used code signed the session in");
  });

  await step("signs in with a recovery code in place of the app, once", async () => {
    // From the session that was just refused the used code.
    const lost = waiting;
    const { context } = expect(
      await lost.who.command("challenge.core", "answer", {
        code: recoveryCodes[0],
      }),
      202
    );
    check(
      context.account?.root == owner.root,
      "the recovery code did not sign in to the account"
    );
    waiting = await proved("username-app-lost-again", owner);
    const { info } = expect(
      await waiting.who.command("challenge.core", "answer", {
        code: recoveryCodes[0],
      }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    check(!waiting.who.context().account, "a used recovery code signed in");
  });

  await step("gets new recovery codes with a code of the app, and the old ones stop working", async () => {
    const person = owner.who;
    const refused = expect(
      await person.command("account.core", "regenerate-recovery-codes", {
        code: recoveryCodes[1],
      }),
      409
    );
    check(refused.info.reason == "wrong", `reason is ${refused.info.reason}`);
    const old = recoveryCodes[1];
    ({ recoveryCodes } = expect(
      await person.command("account.core", "regenerate-recovery-codes", {
        code: await app(),
      }),
      202
    ));
    check(
      recoveryCodes?.length == 10 && !recoveryCodes.includes(old),
      "ten new recovery codes were not answered"
    );
    // From the session that was refused the used recovery code: its second
    // wrong answer of five.
    const { who } = waiting;
    const { info } = expect(
      await who.command("challenge.core", "answer", { code: old }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    check(!who.context().account, "an old recovery code signed in");
  });

  // The account the steps with mail are about. It is made here, and its
  // app is turned off here, so that the app's account above is sent no
  // sixth password.
  let mailOwner;
  await step("turns the app off with a recovery code, not with the password, and the password alone then signs in", async () => {
    mailOwner = await another("username-mail-owner");
    const person = mailOwner.who;
    const { recoveryCodes } = await enrol(mailOwner);
    const { info } = expect(
      await person.command("account.core", "disable-two-factor", {
        password: mailOwner.password,
      }),
      409
    );
    check(info.reason == "wrong", `reason is ${info.reason}`);
    expect(
      await person.command("account.core", "disable-two-factor", {
        code: recoveryCodes[0],
      }),
      202
    );
    const { body } = await proved("username-app-off", mailOwner);
    check(
      !body.required && signedIn(body, mailOwner),
      "a second proof was still asked for"
    );
  });

  // A new address each run: one that was added stays that account's.
  let email;
  await step("asks to add an email, and is mailed a code", async () => {
    email = world.emailFor(`username-${randomBytes(4).toString("hex")}`);
    const { receipt } = expect(
      await mailOwner.who.command("account.core", "add-email", { email }),
      202
    );
    check(receipt.challenge.root, "no challenge in the receipt");
    check(mailOwner.who.token("challenge"), "no challenge cookie was set");
  });

  await step("answers the code, and the address is then the account's", async () => {
    const code = await world.ask(
      "Code mailed to the username account's new test address:"
    );
    const body = expect(
      await mailOwner.who.command("challenge.core", "answer", { code }),
      202
    );
    check(!body?.receipt?.account, "the answer named an account");
    check(
      mailOwner.who.context().account?.root == mailOwner.root,
      "the session lost its account"
    );
    // Asked for again, there is nothing to do.
    expect(await mailOwner.who.command("account.core", "add-email", { email }), 204);
  });

  await step("is refused a second address", async () => {
    const { info } = expect(
      await mailOwner.who.command("account.core", "add-email", {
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
      context.account?.root == mailOwner.root &&
        context.principal?.root == mailOwner.principal,
      "the code signed in to another account"
    );
  });

  // The session the recovery signs in, and the password it sets.
  const forgot = actor("username-forgot");
  const recovered = randomBytes(18).toString("base64url");
  await step("recovers the password with a code mailed to that address, answered as before the address was added, and is signed in", async () => {
    await start(world, forgot);
    const body = expect(await recover(forgot, recovered, mailOwner.username), 202);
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
      context.account?.root == mailOwner.root,
      "the code signed in to another account"
    );
    check(
      forgot.context().account?.root == mailOwner.root,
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
      await signIn(both, { username: mailOwner.username, password: recovered }),
      202
    );
    check(first.required?.method == "email", "no mailed code was asked for");
    check(!first.context && !first.receipt.account, "the password alone named the account");
    check(!both.context().account, "the password alone signed the session in");
    // Sent again, as after a lost answer: the same challenge, and no new code.
    const again = expect(
      await signIn(both, { username: mailOwner.username, password: recovered }),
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
      await signIn(alone, { username: mailOwner.username, password: recovered }),
      202
    );
    check(!body.required && body.context.account, "a second proof was still asked for");
  });
};
