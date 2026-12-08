// Signing in, as every scenario with an account does it. An actor who still
// holds a working signed-in session is left as they are.
const device = { type: "desktop", platform: "browser", agent: "blossm-e2e" };

export const start = async ({ expect }, person) => {
  person.state.cookies = {};
  return expect(
    await person.command("session.core", "start", { device }),
    202
  );
};

export const signedIn = async (person) =>
  Boolean(person.context()?.account) &&
  (await person.fact("principal.core", "roles")).status == 200;

// Saves the session to the actor's address and returns once a challenge is
// waiting for its code.
export const save = async ({ expect, emailFor, wait }, person) => {
  const email = emailFor(person.name);
  const reply = await person.command("session.core", "save", {
    email,
    ...(person.state.notes.password && {
      password: person.state.notes.password,
    }),
  });
  if (reply.status == 400 && /password/.test(reply.body?.message))
    wait(
      `another address: ${person.name}'s configured test address has a password this run does not hold. ` +
        "Pass --email with a new tag, as in you+2@example.com"
    );
  return expect(reply, 202);
};

export const signIn = async (world, person) => {
  if (await signedIn(person)) return;
  await start(world, person);
  await save(world, person);
  const code = await world.ask(
    `Code mailed to ${person.name}'s configured test address:`
  );
  world.expect(
    await person.command("challenge.core", "answer", { code }),
    202
  );
};

// Registering a node gives a session with no account a principal, a scene,
// that scene's group and the node, so scenarios about sharing need no email.
// Returns the receipt naming each. `again` registers within the session the
// person already has: another node under another `as`, or the same node once
// more under the same one. A node is known by its session and the idempotency
// value sent, so a new session with the same value still makes a new node.
export const registerNode = async (world, person, { as = person.name, again } = {}) => {
  if (!again) await start(world, person);
  const { receipt } = world.expect(
    await person.command(
      "node.system",
      "register",
      { network: `${as}.e2e.example.com` },
      { idempotency: `e2e-${as}` }
    ),
    202
  );
  // A session that already has a principal keeps it, and is told of none.
  world.check(
    !receipt.principal ||
      person.context().principal?.root == receipt.principal.root,
    "the session was not given the node's principal"
  );
  return receipt;
};
