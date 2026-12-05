// Two people sharing a scene: one owns it, lets the other in, gives and takes
// roles, puts them out again, and finally deletes it. Neither has an account:
// registering a node gives a session its principal, scene and group, so this
// needs no email. Runs across the session, principal, group, scene, role and
// node domains.
import { start } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, eventually, network } = world;
  const owner = actor("owner");
  const guest = actor("guest");
  let home; // The owner's scene, group and node.
  let visiting; // The guest's principal.
  // The guest's cookies as they are, sent without the reply changing them:
  // a refusal must not decide whether the steps after it can run.
  const asGuest = () => ({ auth: { cookies: { ...guest.state.cookies } } });

  const register = async (person) => {
    await start(world, person);
    const { receipt } = expect(
      await person.command("node.system", "register", {
        network: `${person.name}.e2e.example.com`,
      }),
      202
    );
    check(
      person.context().principal?.root == receipt.principal.root,
      "the session was not given the new principal"
    );
    return receipt;
  };
  const sceneRole = (id) => ({
    id,
    subject: { root: home.scene.root, domain: "scene", service: "core", network },
  });
  const holds = async (person, id, root) =>
    expect(await person.fact("principal.core", "roles"), 200).some(
      (role) => role.id == id && role.subject.root == root
    );

  await step("each registers a node and becomes a principal", async () => {
    home = await register(owner);
    visiting = (await register(guest)).principal;
  });

  await step("the owner holds the scene, its group and its node", async () => {
    await eventually(async () => {
      check(await holds(owner, "SceneAdmin", home.scene.root), "no SceneAdmin");
      check(await holds(owner, "GroupAdmin", home.group.root), "no GroupAdmin");
      check(await holds(owner, "NodeAdmin", home.node.root), "no NodeAdmin");
    });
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

  await step("a member cannot give roles in a scene they do not run", async () => {
    expect(
      await guest.command(
        "principal.core",
        "add-roles",
        { roles: [sceneRole("SceneAdmin")] },
        { root: visiting.root, ...asGuest() }
      ),
      401,
      403
    );
    check(
      !(await holds(guest, "SceneAdmin", home.scene.root)),
      "the role was given all the same"
    );
  });

  await step("the owner gives the guest a role and takes it back", async () => {
    expect(
      await owner.command(
        "principal.core",
        "add-roles",
        { roles: [sceneRole("SceneViewer")] },
        { root: visiting.root }
      ),
      202
    );
    await eventually(async () =>
      check(await holds(guest, "SceneViewer", home.scene.root), "not given yet")
    );
    expect(
      await owner.command(
        "principal.core",
        "remove-roles",
        { roles: [sceneRole("SceneViewer")] },
        { root: visiting.root }
      ),
      202
    );
    await eventually(async () =>
      check(!(await holds(guest, "SceneViewer", home.scene.root)), "still held")
    );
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
    await eventually(async () =>
      expect(
        await owner.fact("scene.core", "deleted", { auth: { cookies: before } }),
        401
      )
    );
  });

  await step("the owner can still leave the deleted scene's session", async () => {
    expect(await owner.command("session.core", "terminate"), 200, 202, 204);
  });
};
