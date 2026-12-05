// Who may change a group: a member cannot, an admin can, an admin's role
// counts in the group's scene, and an admin leaves or steps down only when
// another admin says so. Needs no email.
import { registerNode } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, eventually } = world;
  const founder = actor("founder");
  const deputy = actor("deputy");
  const newcomer = actor("newcomer");
  let home; // The founder's scene and group.
  const who = {}; // Each person's principal.
  // A person's cookies as they are, sent without the reply changing them.
  const as = (person) => ({ auth: { cookies: { ...person.state.cookies } } });
  const group = (person, command, principals) =>
    person.command(
      "group.core",
      command,
      { principals },
      { root: home.group.root, ...as(person) }
    );
  const members = async (person) =>
    expect(
      await person.fact("group.core", "principals", {
        root: home.group.root,
        ...as(person),
      }),
      200
    ).map((principal) => principal.root);

  await step("three people each become a principal", async () => {
    home = await registerNode(world, founder);
    who.founder = home.principal;
    who.deputy = (await registerNode(world, deputy)).principal;
    who.newcomer = (await registerNode(world, newcomer)).principal;
  });

  await step("the founder lets the deputy in as a member", async () => {
    await eventually(async () =>
      expect(
        await group(founder, "add-principals", [
          { ...who.deputy, roles: ["GroupMember"] },
        ]),
        202
      )
    );
    await eventually(async () =>
      check((await members(deputy)).length == 2, "the deputy is not in yet")
    );
  });

  await step("a member cannot let anyone in or put anyone out", async () => {
    expect(
      await group(deputy, "add-principals", [
        { ...who.newcomer, roles: ["GroupMember"] },
      ]),
      403
    );
    expect(await group(deputy, "remove-principals", [who.founder]), 403);
    check((await members(founder)).length == 2, "the group changed anyway");
  });

  await step("a member cannot make themselves an admin", async () => {
    expect(
      await group(deputy, "add-principals", [
        { ...who.deputy, roles: ["GroupAdmin"] },
      ]),
      403
    );
  });

  await step("the founder makes the deputy an admin, who then lets the newcomer in", async () => {
    expect(
      await group(founder, "add-principals", [
        { ...who.deputy, roles: ["GroupAdmin"] },
      ]),
      202
    );
    await eventually(async () =>
      expect(
        await group(deputy, "add-principals", [
          { ...who.newcomer, roles: ["GroupMember"] },
        ]),
        202
      )
    );
    await eventually(async () =>
      check((await members(newcomer)).length == 3, "the newcomer is not in yet")
    );
  });

  await step("an admin cannot leave on their own", async () => {
    expect(await group(founder, "remove-principals", [who.founder]), 403);
  });

  await step("a member can leave on their own", async () => {
    expect(await group(newcomer, "remove-principals", [who.newcomer]), 202);
    await eventually(async () =>
      check(
        !(await members(founder)).includes(who.newcomer.root),
        "the newcomer is still in"
      )
    );
  });

  await step("an admin of the group has an admin's say in its scene", async () => {
    expect(
      await deputy.command("session.core", "change-scene", {
        scene: home.scene.root,
      }),
      202
    );
    check(
      deputy.context().group?.root == home.group.root,
      "the token names no group"
    );
    // Past the gateway, which asks for an admin: refused only because the
    // node's network is not proven.
    const { message } = expect(
      await deputy.command(
        "key.system",
        "create",
        { name: "e2e-deputy", roles: ["NodeNetwork"] },
        as(deputy)
      ),
      403
    );
    check(/verified/.test(message), `refused with: ${message}`);
  });

  await step("the founder makes the deputy a member again, who can let no one in", async () => {
    // Refused with a 409 until the deputy's promotion has landed.
    await eventually(async () =>
      expect(
        await group(founder, "remove-principals", [
          { ...who.deputy, roles: ["GroupAdmin"] },
        ]),
        202
      )
    );
    // At once, with no waiting: the group's own list of admins decides.
    expect(
      await group(deputy, "add-principals", [
        { ...who.newcomer, roles: ["GroupMember"] },
      ]),
      403
    );
    check(
      (await members(founder)).includes(who.deputy.root),
      "stepping down put the deputy out"
    );
    // Refused with a 409 until the deputy's role has come off.
    await eventually(async () =>
      expect(
        await group(founder, "add-principals", [
          { ...who.deputy, roles: ["GroupAdmin"] },
        ]),
        202
      )
    );
  });

  await step("one admin can put the other out", async () => {
    expect(await group(deputy, "remove-principals", [who.founder]), 202);
    // The founder cannot answer in kind, even before their role is gone:
    // two admins can't remove each other and leave the group with none.
    expect(await group(founder, "remove-principals", [who.deputy]), 403);
    await eventually(async () =>
      check(
        !(await members(deputy)).includes(who.founder.root),
        "the founder is still in"
      )
    );
  });
};
