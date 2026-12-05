// Who may change a group: a member cannot, an admin can, and an admin leaves
// only when another admin puts them out. Needs no email.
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

  await step("an admin of the group is not thereby an admin of its scene", async () => {
    expect(
      await deputy.command("session.core", "change-scene", {
        scene: home.scene.root,
      }),
      202
    );
    expect(
      await deputy.command(
        "principal.core",
        "add-roles",
        {
          roles: [
            {
              id: "SceneAdmin",
              subject: {
                root: home.scene.root,
                domain: "scene",
                service: "core",
                network: world.network,
              },
            },
          ],
        },
        { root: who.deputy.root, ...as(deputy) }
      ),
      403
    );
  });

  await step("one admin can put the other out", async () => {
    expect(await group(deputy, "remove-principals", [who.founder]), 202);
    await eventually(async () =>
      check(
        !(await members(deputy)).includes(who.founder.root),
        "the founder is still in"
      )
    );
  });
};
