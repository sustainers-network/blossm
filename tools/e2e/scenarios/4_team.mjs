// Two people sharing a scene: one owns it, lets the other in, gives and takes
// roles, puts them out again, and finally deletes it. Neither has an account:
// registering a node gives a session its principal, scene and group, so this
// needs no email. Runs across the session, principal, group, scene, role and
// node domains.
import { registerNode, start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, eventually, network } = world;
  const owner = actor("owner");
  const guest = actor("guest");
  let home; // The owner's scene, group and node.
  let visiting; // The guest's principal.
  // The guest's cookies as they are, sent without the reply changing them:
  // a refusal must not decide whether the steps after it can run.
  const asGuest = () => ({ auth: { cookies: { ...guest.state.cookies } } });

  const holds = async (person, id, root) =>
    expect(await person.fact("principal.core", "roles"), 200).some(
      (role) => role.id == id && role.subject.root == root
    );

  await step("each registers a node and becomes a principal", async () => {
    home = await registerNode(world, owner);
    visiting = (await registerNode(world, guest)).principal;
  });

  await step("the owner holds both roles in the scene's group, and no other", async () => {
    await eventually(async () => {
      check(await holds(owner, "GroupMember", home.group.root), "no GroupMember");
      check(await holds(owner, "GroupAdmin", home.group.root), "no GroupAdmin");
    });
    const roles = expect(await owner.fact("principal.core", "roles"), 200);
    check(roles.length == 2, `roles are ${JSON.stringify(roles)}`);
  });

  await step("the owner enters their scene", async () => {
    expect(
      await owner.command("session.core", "change-scene", {
        scene: home.scene.root,
      }),
      202
    );
    check(
      owner.context().scene?.root == home.scene.root,
      "the token names no scene"
    );
    check(owner.context().node?.root == home.node.root, "the token names no node");
    check(owner.context().group?.root == home.group.root, "the token names no group");
    const deleted = expect(await owner.fact("scene.core", "deleted"), 200);
    check(deleted === false, `deleted is ${deleted}`);
  });

  await step("a stranger cannot see, join or enter it", async () => {
    expect(
      await guest.fact("group.core", "principals", { root: home.group.root }),
      403
    );
    expect(
      await guest.command(
        "group.core",
        "add-principals",
        { principals: [{ ...visiting, roles: ["GroupAdmin"] }] },
        { root: home.group.root }
      ),
      403
    );
    expect(
      await guest.command("session.core", "change-scene", {
        scene: home.scene.root,
      }),
      403
    );
    check(guest.token(), "being refused ended the stranger's session");
  });

  await step("the owner lets the guest in, and the guest sees the group", async () => {
    expect(
      await owner.command(
        "group.core",
        "add-principals",
        { principals: [{ ...visiting, roles: ["GroupMember"] }] },
        { root: home.group.root }
      ),
      202
    );
    await eventually(async () => {
      const members = expect(
        await guest.fact("group.core", "principals", { root: home.group.root }),
        200
      );
      check(members.length == 2, `members are ${JSON.stringify(members)}`);
      const groups = expect(await guest.fact("principal.core", "groups"), 200);
      check(
        groups.some((group) => group.root == home.group.root),
        "the guest's groups don't list it"
      );
    });
  });

  await step("the guest enters the scene", async () => {
    expect(
      await guest.command("session.core", "change-scene", {
        scene: home.scene.root,
      }),
      202
    );
    check(guest.context().scene?.root == home.scene.root, "the token names no scene");
  });

  await step("a member without the role is refused, and stays signed in", async () => {
    const before = { ...guest.state.cookies };
    const refused = await guest.command("key.system", "create", {
      name: "e2e-not-allowed",
      roles: ["NodeNetwork"],
    });
    const kept = guest.token();
    // The steps after this one need the guest signed in either way.
    guest.state.cookies = before;
    expect(refused, 403);
    check(kept, "lacking a permission ended the member's session");
  });

  await step("the owner makes the guest an admin and a member again", async () => {
    const change = (command, roles) =>
      owner.command(
        "group.core",
        command,
        { principals: [{ ...visiting, roles }] },
        { root: home.group.root }
      );
    expect(await change("add-principals", ["GroupAdmin"]), 202);
    await eventually(async () =>
      check(await holds(guest, "GroupAdmin", home.group.root), "not given yet")
    );
    expect(await change("remove-principals", ["GroupAdmin"]), 202);
    await eventually(async () =>
      check(!(await holds(guest, "GroupAdmin", home.group.root)), "still held")
    );
    check(await holds(guest, "GroupMember", home.group.root), "put out of the group");
  });

  await step("the owner puts the guest out, and the guest's token for the scene stops working", async () => {
    expect(
      await owner.command(
        "group.core",
        "remove-principals",
        { principals: [visiting] },
        { root: home.group.root }
      ),
      202
    );
    // Sent with the cookies as they were: the refusal ends the guest's session.
    const before = asGuest();
    await eventually(async () => {
      const refused = expect(
        await guest.fact("group.core", "principals", {
          root: home.group.root,
          ...before,
        }),
        401
      );
      check(
        refused.message == "This scene isn't accessible.",
        `refused with: ${refused.message}`
      );
    });
  });

  await step("the guest can end that session, and a new one finds the group closed", async () => {
    expect(await guest.command("session.core", "terminate"), 200, 202, 204);
    const fresh = actor("guest-again");
    await start(world, fresh);
    expect(
      await fresh.fact("group.core", "principals", { root: home.group.root }),
      403
    );
  });

  await step("the owner deletes the scene, and its tokens stop working", async () => {
    const before = { ...owner.state.cookies };
    expect(
      await owner.command("scene.core", "delete", { scene: home.scene }),
      202
    );
    // At once, with no waiting: the 202 is only answered once the delete is
    // written.
    check(
      expect(
        await owner.fact("scene.core", "deleted", { auth: { cookies: before } }),
        200
      ) === true,
      "the deleted fact did not report the scene deleted"
    );
    expect(
      await owner.fact("group.core", "principals", {
        root: home.group.root,
        auth: { cookies: before },
      }),
      401
    );
  });

  await step("the owner can still leave the deleted scene's session", async () => {
    expect(await owner.command("session.core", "terminate"), 200, 202, 204);
  });
};
