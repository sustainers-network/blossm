// Someone with no account: what a session alone can and cannot do.
import { tokenHeader } from "../actor.mjs";
import { start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, network } = world;
  const visitor = actor("visitor");

  await step("starts a session and is handed a token for it", async () => {
    const { context, receipt } = await start(world, visitor);
    check(visitor.token(), "no access cookie was set");
    check(context.network == network, `context names ${context.network}`);
    check(
      visitor.context().session.root == receipt.session.root,
      "the token names another session than the receipt"
    );
  });

  await step("is told its session is not terminated", async () => {
    const terminated = expect(
      await visitor.fact("session.core", "terminated"),
      200
    );
    check(terminated === false, `terminated is ${terminated}`);
  });

  await step("can read the key its token was signed with", async () => {
    const { kid } = tokenHeader(visitor.token());
    const { key } = expect(
      await visitor.fact(undefined, "public-key", {
        query: { version: kid },
        auth: { none: true },
      }),
      200
    );
    check(key, "no key came back");
  });

  await step("cannot read a key version that was disabled", async () => {
    expect(
      await visitor.fact(undefined, "public-key", {
        query: { version: 1 },
        auth: { none: true },
      }),
      404
    );
  });

  await step("is refused what needs a principal", async () => {
    expect(await visitor.fact("principal.core", "roles"), 403);
    check(visitor.token(), "a refusal for lacking a principal ended the session");
  });

  await step("is refused with no token at all", async () => {
    expect(
      await visitor.fact("session.core", "terminated", { auth: { none: true } }),
      401
    );
  });

  await step("is refused with a token that was altered", async () => {
    const cookies = { ...visitor.state.cookies };
    const last = Object.keys(cookies)
      .filter((name) => name.startsWith("access"))
      .sort()
      .at(-1);
    cookies[last] =
      cookies[last].slice(0, -2) + (cookies[last].endsWith("AA") ? "BB" : "AA");
    expect(
      await visitor.fact("session.core", "terminated", { auth: { cookies } }),
      401
    );
  });

  await step("is refused an answer to a challenge it never asked for", async () => {
    expect(
      await visitor.command("challenge.core", "answer", { code: "000000" }),
      401
    );
    check(
      visitor.token(),
      "a refusal about the challenge token ended the session"
    );
  });

  await step("ends its session, and the old token stops working", async () => {
    const cookies = { ...visitor.state.cookies };
    expect(await visitor.command("session.core", "terminate"), 200, 202, 204);
    check(!visitor.token(), "the access cookie was not removed");
    check(
      expect(
        await visitor.fact("session.core", "terminated", { auth: { cookies } }),
        200
      ) === true,
      "the terminated fact did not report the session ended"
    );
    expect(
      await visitor.view("session", "sessions", { auth: { cookies } }),
      401
    );
  });
};
