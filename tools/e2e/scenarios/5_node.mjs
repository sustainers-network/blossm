// Another network joining this one: an account holder registers a node for
// it, proves the network is theirs, and the node's key then acts on its own.
// This is the door every application built on this network comes through.
import { device, signIn } from "../sign_in.mjs";

export default async (world) => {
  const { actor, step, expect, check, wait, nodeNetwork } = world;
  const alice = actor("alice");
  const notes = alice.state.notes;
  // Held only for this run: a key's secret is shown once and never stored.
  let key;
  let connection;

  await step("an account holder registers a node for their network", async () => {
    await signIn(world, alice);
    if (!notes.node) {
      if (!nodeNetwork)
        wait("a domain to register: pass --node-network <domain you control>");
      // The same value on every try, so a run that lost the answer gets the
      // same node from the session it is still in.
      const { receipt } = expect(
        await alice.command(
          "node.system",
          "register",
          { network: nodeNetwork },
          { idempotency: `e2e-${nodeNetwork}` }
        ),
        202
      );
      notes.node = { ...receipt.node, registered: nodeNetwork };
      notes.scene = receipt.scene;
      alice.save();
    }
    // A later sign-in starts outside the node's scene.
    if (alice.context().node?.root != notes.node.root)
      expect(
        await alice.command("session.core", "change-scene", {
          scene: notes.scene.root,
        }),
        200,
        202
      );
    check(
      alice.context().node?.root == notes.node.root,
      `the session is in ${JSON.stringify(alice.context().node)}`
    );
  });

  await step("a key is refused until the network is proven", async () => {
    if (notes.node.verified) return;
    expect(
      await alice.command("key.system", "create", {
        name: "e2e-too-early",
        roles: ["NodeNetwork"],
      }),
      403
    );
  });

  await step("the network is proven through its DNS", async () => {
    if (notes.node.verified) return;
    const verified = await alice.command("node.system", "verify");
    if (verified.status == 400 && verified.body.info?.record)
      wait(
        `a DNS record: ${verified.body.info.record} TXT "${verified.body.info.value}"`
      );
    // Verified now or before, the answer names the network it is of.
    const { network } = expect(verified, 200, 202);
    check(
      network == notes.node.registered.toLowerCase(),
      `the node is of ${network}`
    );
    notes.node.verified = true;
    alice.save();
  });

  await step("the node makes a key", async () => {
    const made = expect(
      await alice.command("key.system", "create", {
        name: `e2e-${Date.now()}`,
        roles: ["NodeNetwork"],
      }),
      202
    );
    check(made.root && made.secret, "no key root and secret came back");
    key = made;
  });

  // The very next request, with no waiting: the secret is only answered once
  // the key and its principal's roles are written.
  await step("the key opens a connection at once", async () => {
    const opened = expect(
      await alice.command(
        "connection.system",
        "open",
        {},
        { auth: { basic: `${key.root}:${key.secret}` } }
      ),
      200,
      202
    );
    check(opened.token?.value, "no token came back");
    connection = opened.token.value;
  });

  await step("a wrong secret opens nothing", async () => {
    expect(
      await alice.command(
        "connection.system",
        "open",
        {},
        { auth: { basic: `${key.root}:${key.secret.slice(0, -1)}x` } }
      ),
      401
    );
  });

  await step("a connection cannot renew itself", async () => {
    expect(
      await alice.command(
        "connection.system",
        "open",
        {},
        { auth: { bearer: connection } }
      ),
      403
    );
  });

  await step("the connection publishes an update", async () => {
    expect(
      await alice.command(
        "updates.system",
        "push",
        { name: "e2e", type: "update", id: `e2e-${Date.now()}` },
        { auth: { bearer: connection } }
      ),
      200,
      202,
      204
    );
  });

  // What the node's server does for each of its visitors. Sent with the
  // connection alone, so the session Alice holds is not replaced.
  const startAsNode = () =>
    alice.command(
      "session.core",
      "start",
      { device },
      { auth: { bearer: connection } }
    );

  // The token of a session the connection started, as its visitor holds it.
  // Sent in place of Alice's cookies, which no reply to it changes.
  let visitor;
  const startAsVisitor = () =>
    alice.command("session.core", "start", { device }, { auth: { cookies: visitor } });

  await step("the connection starts a session for the node's network", async () => {
    const reply = await startAsNode();
    const started = expect(reply, 202);
    check(
      started.context?.network == notes.node.registered.toLowerCase(),
      `the session is for ${started.context?.network}`
    );
    check(
      started.context?.origin?.root == key.root && !started.context?.key,
      `the session comes from ${JSON.stringify(started.context?.origin)}`
    );
    check(reply.cookies.access, "no session token came back");
    visitor = reply.cookies;
  });

  await step("that session starts another for the node's network", async () => {
    const started = expect(await startAsVisitor(), 202);
    check(
      started.context?.network == notes.node.registered.toLowerCase() &&
        started.context?.origin?.root == key.root,
      `the session is ${JSON.stringify(started.context)}`
    );
  });

  // What another network's gateway asks for each request of its visitor: the
  // visitor's own token, and nothing that names a key.
  const stands = (auth, sent) =>
    alice.fact("key.system", "valid", { ...sent, ...(auth && { auth }) });
  const only = (reply, valid) => {
    const body = expect(reply, 200);
    check(
      body.valid === valid && Object.keys(body).length == 1,
      `the answer is ${JSON.stringify(body)}`
    );
  };

  await step("the session is told the key it came from stands", async () => {
    only(await stands({ cookies: visitor }), true);
    // Alice's own session came from no key, and the connection names its
    // key as something else. Naming the key in the path or the query asks
    // about nothing.
    const named = { root: key.root, query: { root: key.root } };
    only(await stands(undefined, named), false);
    only(await stands({ bearer: connection }, named), false);
    only(await stands({ none: true }, named), false);
  });

  await step("the node revokes the key, and it stops working", async () => {
    expect(
      await alice.command("key.system", "revoke", {}, { root: key.root }),
      200,
      202,
      204
    );
    expect(
      await alice.command(
        "connection.system",
        "open",
        {},
        { auth: { basic: `${key.root}:${key.secret}` } }
      ),
      401,
      403
    );
    expect(
      await alice.command(
        "updates.system",
        "push",
        { name: "e2e", type: "update", id: `e2e-${Date.now()}` },
        { auth: { bearer: connection } }
      ),
      401,
      403
    );
    // The route that starts a session asks for no token, so the command
    // itself refuses the connection of a revoked key, and the session that
    // connection started before.
    expect(await startAsNode(), 401);
    expect(await startAsVisitor(), 401);
    // And the session it started is told so, the next time it is asked.
    only(await stands({ cookies: visitor }), false);
  });
};
