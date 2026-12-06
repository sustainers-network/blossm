// Which networks a group lets in: an admin adds and removes them, a member
// and a stranger cannot, and the network an admin acts through stays. Needs
// no email. With one network deployed this shows who may change the list,
// not what a listed network can then do.
import { registerNode } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, eventually, network } = world;
  const keeper = actor("keeper");
  const helper = actor("helper");
  const outsider = actor("outsider");
  const other = "e2e-other.example";
  let home; // The keeper's scene and group.
  let helping; // The helper's principal.
  // A person's cookies as they are, sent without the reply changing them.
  const as = (person) => ({ auth: { cookies: { ...person.state.cookies } } });
  const networks = (person, command, list) =>
    person.command(
      "group.core",
      command,
      { networks: list },
      { root: home.group.root, ...as(person) }
    );

  await step("a keeper founds a group and lets a helper in as a member", async () => {
    home = await registerNode(world, keeper);
    helping = (await registerNode(world, helper)).principal;
    await registerNode(world, outsider);
    await eventually(async () =>
      expect(
        await keeper.command(
          "group.core",
          "add-principals",
          { principals: [{ ...helping, roles: ["GroupMember"] }] },
          { root: home.group.root, ...as(keeper) }
        ),
        202
      )
    );
  });

  await step("a member and a stranger cannot change the networks", async () => {
    for (const person of [helper, outsider]) {
      expect(await networks(person, "add-networks", [other]), 403);
      expect(await networks(person, "remove-networks", [network]), 403);
    }
  });

  await step("the keeper is refused a network that is not a domain", async () => {
    expect(await networks(keeper, "add-networks", ["not a domain"]), 400);
  });

  await step("the keeper lets another network in, and it stays in", async () => {
    // Refused with a 409 until the helper's joining has landed.
    await eventually(async () =>
      expect(await networks(keeper, "add-networks", [other]), 202)
    );
    // 204 says there was nothing to add: the group now lists it.
    await eventually(async () =>
      expect(await networks(keeper, "add-networks", [other]), 204)
    );
  });

  await step("the keeper cannot shut out the network they act through", async () => {
    expect(await networks(keeper, "remove-networks", [network]), 400);
    expect(await networks(keeper, "remove-networks", [other, network]), 400);
  });

  await step("the keeper shuts the other network out again", async () => {
    expect(await networks(keeper, "remove-networks", [other]), 202);
    await eventually(async () =>
      expect(await networks(keeper, "remove-networks", [other]), 204)
    );
  });
};
