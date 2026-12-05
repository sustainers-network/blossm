// Two people with accounts: neither reaches what is the other's.
import { signIn } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, network } = world;
  const alice = actor("alice");
  const bob = actor("bob");

  await step("both are signed in", async () => {
    await signIn(world, alice);
    await signIn(world, bob);
    check(
      alice.context().account.root != bob.context().account.root,
      "both hold the same account"
    );
    check(
      alice.context().principal.root != bob.context().principal.root,
      "both act as the same principal"
    );
  });

  await step("one holds no role over the other's account", async () => {
    const roles = expect(await bob.fact("principal.core", "roles"), 200);
    const hers = alice.context().account.root;
    check(
      !roles.some((role) => role.subject.root == hers),
      `bob's roles are ${JSON.stringify(roles)}`
    );
  });

  await step("no route lets one give themselves a role over the other's account", async () => {
    const hers = alice.context().account;
    expect(
      await bob.command(
        "principal.core",
        "add-roles",
        {
          roles: [
            {
              id: "AccountAdmin",
              subject: {
                root: hers.root,
                domain: "account",
                service: "core",
                network,
              },
            },
          ],
        },
        { root: bob.context().principal.root }
      ),
      // Roles are only ever given by the commands that own them: there is
      // no such route. A gateway that isn't there answers either way.
      404,
      503
    );
    const roles = expect(await bob.fact("principal.core", "roles"), 200);
    check(
      !roles.some((role) => role.subject.root == hers.root),
      "the role was given all the same"
    );
  });
};
