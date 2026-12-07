// One person with two scenes: the session is in one at a time, and what it
// may do follows the scene it is in. Needs no email.
import { registerNode } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, eventually } = world;
  const keeper = actor("keeper");
  let first;
  let second;
  const enter = async (place) =>
    eventually(async () =>
      expect(
        await keeper.command("session.core", "change-scene", {
          scene: place.scene.root,
        }),
        202
      )
    );

  await step("registers two nodes in one session, each with its own scene", async () => {
    first = await registerNode(world, keeper);
    second = await registerNode(world, keeper, {
      as: "keeper-second",
      again: true,
    });
    check(first.scene.root != second.scene.root, "both nodes share a scene");
    check(
      keeper.context().principal.root == first.principal.root,
      "the second node changed who the session is"
    );
  });

  await step("registers the first again, as after a lost answer, and gets the same node", async () => {
    const again = await registerNode(world, keeper, { again: true });
    for (const part of ["node", "scene", "group", "principal"])
      check(
        again[part]?.root == first[part].root,
        `the ${part} is ${JSON.stringify(again[part])}, not ${first[part].root}`
      );
  });

  await step("is refused the same value for another network, and any node without a value", async () => {
    expect(
      await keeper.command(
        "node.system",
        "register",
        { network: "keeper-other.e2e.example.com" },
        { idempotency: "e2e-keeper" }
      ),
      409
    );
    expect(
      await keeper.command("node.system", "register", {
        network: "keeper-third.e2e.example.com",
      }),
      400
    );
  });

  await step("is in both scenes' groups", async () => {
    await eventually(async () => {
      const groups = expect(
        await keeper.fact("principal.core", "groups"),
        200
      ).map((group) => group.root);
      check(
        groups.includes(first.group.root) && groups.includes(second.group.root),
        `groups are ${groups}`
      );
    });
  });

  await step("enters one, then the other, and the token follows", async () => {
    await enter(first);
    check(keeper.context().node.root == first.node.root, "not in the first node");
    await enter(second);
    check(keeper.context().node.root == second.node.root, "not in the second node");
    check(
      keeper.context().scene.root == second.scene.root,
      "the token still names the first scene"
    );
  });

  await step("cannot enter a scene that does not exist", async () => {
    const before = { ...keeper.state.cookies };
    expect(
      await keeper.command(
        "session.core",
        "change-scene",
        { scene: "00000000-0000-4000-8000-000000000000" },
        { auth: { cookies: before } }
      ),
      404
    );
  });

  await step("is refused a key for a node whose network is not proven", async () => {
    const { message } = expect(
      await keeper.command(
        "key.system",
        "create",
        { name: "e2e-too-early", roles: ["NodeNetwork"] },
        { auth: { cookies: { ...keeper.state.cookies } } }
      ),
      403
    );
    check(/verified/.test(message), `refused with: ${message}`);
  });

  await step("is told the DNS record that would prove it", async () => {
    const { info } = expect(
      await keeper.command(
        "node.system",
        "verify",
        {},
        { auth: { cookies: { ...keeper.state.cookies } } }
      ),
      400
    );
    check(
      info.type == "TXT" && info.value == `blossm-node=${second.node.root}`,
      `told ${JSON.stringify(info)}`
    );
  });
};
