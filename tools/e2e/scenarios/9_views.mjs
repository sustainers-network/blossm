// Two people with no account, each reading the view of their own session.
// A view is filled from events after the fact, so the first read may wait.
import { registerNode, start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, eventually } = world;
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

  // The scenes view is shown by group: a scene's row belongs to the scene's
  // group. Everyone here has a scene of their own, so each check looks for
  // the owner's scene among what comes back.
  const owner = actor("scene-owner");
  const guest = actor("scene-guest");
  const outsider = actor("scene-outsider");
  let home;
  let visiting;
  const sees = async (who) =>
    expect(await who.view(undefined, "scenes"), 200).content.some(
      (row) => row.headers.id == home.scene.root
    );
  // Let in with a role; put out with none named, which takes every role.
  const membership = (command, roles) =>
    owner.command(
      "group.core",
      command,
      { principals: [{ ...visiting, ...(roles && { roles }) }] },
      { root: home.group.root }
    );

  await step(
    "registers a node, and soon sees its scene in the scenes view",
    async () => {
      home = await registerNode(world, owner);
      visiting = (await registerNode(world, guest)).principal;
      await registerNode(world, outsider);
      await eventually(async () =>
        check(await sees(owner), "the owner's scene is not in their view")
      );
      const [row] = expect(
        await owner.view(undefined, "scenes"),
        200
      ).content.filter((row) => row.headers.id == home.scene.root);
      check(
        row.body.subject.root == home.node.root,
        "the scene's row is not of the owner's node"
      );
    }
  );

  await step("is not shown to people outside the scene's group", async () => {
    check(!(await sees(guest)), "the guest sees a scene they are not in");
    check(!(await sees(outsider)), "the outsider sees a scene they are not in");
  });

  await step(
    "is shown to a guest once they are let into the group",
    async () => {
      expect(await membership("add-principals", ["GroupMember"]), 202);
      await eventually(async () =>
        check(await sees(guest), "the guest does not see the scene yet")
      );
      check(await sees(owner), "the owner lost sight of their scene");
      check(
        !(await sees(outsider)),
        "the outsider sees a scene they are not in"
      );
    }
  );

  await step(
    "is hidden from the guest again once they are put out",
    async () => {
      expect(await membership("remove-principals"), 202);
      await eventually(async () =>
        check(!(await sees(guest)), "the guest still sees the scene")
      );
    }
  );

  await step("is refused the scenes view with no token", async () => {
    expect(
      await owner.view(undefined, "scenes", { auth: { none: true } }),
      401
    );
  });
};
