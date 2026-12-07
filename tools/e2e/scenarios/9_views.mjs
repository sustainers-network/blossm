// Two people with no account, each reading the view of their own session.
// A view is filled from events after the fact, so the first read may wait.
import { start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check } = world;
  const first = actor("viewer");
  const second = actor("other-viewer");

  // Asked again for a short while: the projection runs after the command.
  const own = async (who) => {
    let content;
    for (let tries = 0; tries < 20; tries++) {
      ({ content } = expect(await who.view("session", "sessions"), 200));
      if (content.length) break;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return content;
  };

  await step(
    "starts a session, and soon sees it in the sessions view",
    async () => {
      await start(world, first);
      const content = await own(first);
      check(content.length == 1, `${content.length} sessions came back`);
      check(content[0].body.device, "the session's device is not in the view");
    }
  );

  await step("sees only its own session, never another's", async () => {
    await start(world, second);
    const [mine, theirs] = [await own(first), await own(second)];
    check(mine.length == 1 && theirs.length == 1, "a session is missing");
    check(
      mine[0].headers.id != theirs[0].headers.id,
      "two sessions were shown the same row"
    );
    for (const [who, rows] of [
      [first, mine],
      [second, theirs],
    ])
      check(
        rows[0].headers.id == who.context().session.root,
        "the row is of another session than the token's"
      );
  });

  await step("is refused the view with no token", async () => {
    expect(
      await first.view("session", "sessions", { auth: { none: true } }),
      401
    );
  });
};
