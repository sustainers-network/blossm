# Known risks in the system service

Things this service knowingly leaves open, and why. Each entry says what could
happen, who could cause it, and what would have to change for it to matter.
Add to this file whenever a fix leaves something behind; remove an entry when
it is closed.

## Updates

- **The `updates.channel` fact takes only plain names.** A context, view name
  or key must be letters, digits, `-` and `_`. A view keyed by something with
  a dot or a colon in it could not be subscribed to. Root ids and the names in
  this repository hold neither.
- **A subscriber and a publisher meet only if both spell the view's network
  the same way.** A view served from one network and subscribed to from
  another has not been tried.
- **A push is a hint, not a delivery.** Pushpin holds subscriptions in memory
  and keeps no messages. A push sent while a client is disconnected, or while
  the Pushpin VM restarts, is gone, and a projection logs a failed push and
  carries on. A client must read the view again after it connects or
  reconnects. A view that must never be stale needs a client that also
  rereads on a timer.
- **A deleted view sends no push.** The command accepts `type: delete`, but
  projections do not call it when they delete.
- **A stream can outlive its token.** The gateway checks the `updates` token
  when the stream opens. Pushpin then holds the stream with no further check,
  so a client keeps hearing that a view changed, not what changed, after the
  token expires, until it disconnects. Nothing ends a held stream today.
- **No client has subscribed in the cloud.** The publish path and the public
  route are checked; a real subscription waits for a deployed view store. How
  a browser presents the token (it cannot set a header on an `EventSource`)
  is undecided.
- **The publish port has no authentication.** The firewall of the `updates`
  network is the whole control: see `docs/UPDATES.md`. Anything else placed
  in subnet `updates-push`, or a wider firewall rule, could push false
  "changed" hints to any channel. It could not read or change a view.
- **The updates host has no rate limit.** It is one small VM behind no load
  balancer. Anyone can open connections to it until it runs out; requests
  without a token are refused by the gateway but still cost a connection.
  The gateway sees the VM's address as the caller for every request.


## Key and connection

- **A revoked key's open connection is ended by whoever is asked, not
  here.** Revoking stops the key authenticating at once. A connection token
  it opened earlier is refused by the gateways' key check on every strict
  route, from `@blossm/cli` `0.0.1966`. Gateways deployed with an older CLI
  let such a token pass routes with `privileges: none` until it expires, up
  to 90 days. `session.start` is on a route that asks for no token, so it
  asks the `key.valid` fact itself, on every start. The other routes that
  ask for no token, `session.terminate` and `session.change-scene`, do not:
  both need a session, which a connection token does not hold.
- **Revoking a key does not terminate the sessions its connection started,
  but it does revoke their use on strict routes.** Their tokens remain
  unexpired for up to 90 days, or until the session is terminated. A
  gateway built with `@blossm/cli` `0.0.1998` checks the token's `origin`
  on every strict route, including strict routes with `privileges: none`,
  and refuses it from the next request after the key is revoked or its
  scene is deleted. A `protection: context` route runs none of those strict
  checks: `session.terminate` and `session.change-scene` remain context
  routes, while `session.start` checks `key.valid` in the command before
  starting another session. Tokens signed by `session.access` or
  `session.change-scene` retain the same session and expiry and remain
  subject to the origin check on strict routes.
- **A node that replaces its key cuts its visitors' sessions off.** Their
  tokens name the old key, so once it is revoked they are refused on strict
  routes and start no new session. The node's server starts each visitor's
  next session with its new connection.
- **A session's token and the events its commands write name the key it
  comes from.** The `origin` is the key's root alone, a reference like the
  session's own, with no hash, secret or principal. Every event keeps the
  context of the request that wrote it, so the root is in those too, and
  the node's own network can read it in its visitors' tokens.
- **Deleting a node's scene ends its keys, and nothing brings them back.**
  `key.state` refuses a key whose stored scene is deleted, or whose
  principal an admin has put out of the scene's group, as it refuses a
  revoked one. So such a key opens no connection, its connection token is
  refused on strict routes, and neither it nor a session that came from it
  starts a session. Nothing is written to the key: it is not marked
  revoked, and its principal keeps its `NodeNetwork` role over the node
  until `key.revoke` is called. A scene cannot be restored, and no command
  deletes a node, so the node stays registered and verified with no scene
  to make a key in.
- **Sessions that came from a key outlive it on a gateway that has not been
  deployed again.** Revoking the key or deleting its node's scene stops new
  starts, as above. A session already started through it carries the key's
  root as `origin`. A gateway built with `@blossm/cli` `0.0.1998` checks
  that origin on every strict route, by `key.state` on this network and by
  the `key.valid` route from another, and refuses the session with a 401
  from the next request after the key is gone. A gateway built with an
  earlier CLI looks at a token's `session`, `scene` and `key` and not at its
  `origin`, so there such a session goes on passing strict routes until its
  token expires, up to 90 days, unless it is terminated itself. The check
  holds gateway by gateway, from each one's own deploy, on this network and
  on every other. The owner reports every command, fact and view gateway of
  development deployed again on `0.0.1998` on 2026-12-09, so the earlier
  case no longer describes development. It describes any other network
  until its gateways are built with that CLI. What stays open after that:
  - Routes that are not strict check no origin: `session.terminate`,
    `session.change-scene` and `key.valid` itself. `session.start` checks it
    in the command.
  - The check is proven by Toolbox's own tests and by no test here: there
    is no second network to run it from, and `tools/e2e/scenarios/5_node.mjs`
    asks the `key.valid` route itself, not a strict route with a visitor's
    token after the key is revoked.
  - Each strict request of such a session costs the key's three internal
    calls, and from another network one request to this one's gateway
    first. While the key facts are down those sessions are refused on every
    strict route, with a 500.
- **Each start for another network costs three internal calls.**
  `session.start` asks `key.valid`, which asks `key.state`, which reads the
  key's events and asks `scene.deleted`, which reads the scene and the
  key's principal. So does every strict request that carries a key, and
  every Basic sign-in. Nothing is remembered, so a revocation or a deletion
  holds from the next request. When any of them cannot be reached the
  request fails and nothing is let through: a node's visitors get no
  session while a key or scene fact is down, and starts on this network go
  on.
- **A key's state is read only from inside this deployment.** The
  `key.state` fact returns the stored hash of the secret, so it is on no
  gateway: a node sees its secret once, in the answer to `key.create`.
  Putting the fact on a gateway again would hand that hash to anyone the
  route lets in. A gateway whose core network is another network has no way
  to read `key.state`, so key sign-in there does not work.
- **`key.valid` is on a public route, and anyone can ask it.**
  `GET f.key.system.<network>/valid` asks for no token. It answers only
  whether the key that the caller's own session came from still stands:
  the key is the `origin` of a token this network signed, written by
  `session.start` alone, and never the path, the query or a connection's
  `key`. So nobody learns of a key but their own session's, and a node's
  visitor does learn, by asking, when the node's key has gone. What it
  leaves open:
  - Nothing limits how often it is asked, and this repository has no
    limiter to put in front of it. A request with no token or no origin
    costs the gateway and the fact and reads nothing. A request with a
    session token of another network costs the three internal calls below,
    each time, for the 90 days the token lasts and after its key is gone.
    The stream path of the route, `/valid/stream`, costs the same.
  - None of a strict route's checks run on it. A token whose session is
    terminated, or whose scene is deleted, is still answered about its key.
    The gateway that asks has run its own checks first.
  - A token that names a connection's own key is answered `false`, not
    whether that key is good. A machine token of another network is not
    checked through this route.
  - When the key or scene facts cannot be reached the answer is a 500, and
    a gateway that asks lets nothing through: another network's visitors
    are refused on its strict routes while this one's key facts are down.
    The same holds when this gateway cannot check a token that was sent,
    such as when the public key cannot be fetched: a 5xx, and no answer.
- **A request to `key.create` can be answered 409 when its notice runs at
  the same moment.** Its step `principal-setup` writes two events, and the
  released store can take a step it reads while the other run commits it
  for a different one. See Retries in `services/core/RISKS.md`. The key is
  written and its setup is finished by the next try, but that request is
  not answered its secret, so that key is lost as below.
- **After a key is replaced, its node can be refused for a while.** Toolbox
  keeps a node's connection token per network, not per key, so it can go on
  presenting the old key's token until that copy expires.

- **A lost answer to `key.create` costs that one key.** The key, its
  principal's roles and `complete` are written before the secret is answered,
  and the secret is kept nowhere: only its hash is stored, and it is in no
  event, step, log or error. So if the answer does not reach the caller, or
  the request stops after the key is written, the key exists with its roles
  (the event's notice finishes them) and nobody can ever use it. Nothing
  answers a secret twice. The caller makes another key. Keeping a secret to
  hand out again would mean storing something as good as the credential,
  which this network does not do.
- **`yarn register-node` can leave a key whose secret nobody holds.**
  `key.create` answers a secret once. If the answer is lost, or the owner's
  computer stops between this network storing the key and the secret
  reaching the disk, the key is there and its secret is gone. The tool
  never asks for a key twice, removes its empty file and says so, and the
  owner runs again for another key. Closing it would need a key whose
  secret can be asked for again by whoever made it, or one the caller
  makes and sends. What else the tool leaves open:
  - It has not been run against the network. Its requests and what it
    takes for an answer are read from the commands' code and from
    `tools/e2e/scenarios/5_node.mjs`, and tested against answers made up
    from them.
  - The secret is in a plain file, readable by the owner's account, until
    the owner stores it and removes the file. Removing a file does not wipe
    it from the disk.
  - A run without `--scene` after a node was registered makes a second
    node for the same domain. Nothing here lists or removes a node.
  - It needs `node.verify` to answer the node's network, which it does from
    this change on. Against a `node.verify` deployed before it, every run
    stops at the DNS check with nothing made.
  - The file is made, checked and removed by its path, since Node opens no
    file relative to an open directory. The tool checks that the path still
    leads to the file it made before it writes and before it removes, and
    writes only to the file it holds open. The removal itself is by path, after
    the last check. Something that replaces the file or its directory in the
    moment between that check and the removal has whatever now sits at the
    path removed instead, empty or not.
  - Only the file's own directory has to be the owner's alone. Someone who
    can write to that directory, or to any directory above it (which lets
    them rename the owner's directory aside and put another in its place),
    can make that replacement. The tool finds a replacement out when it
    looks again and stops, with a key to revoke if one was already made,
    but not one made in the moment before a removal. Run it with an output
    path whose every parent directory is the owner's alone.
  - The mailed code is read from the terminal in raw mode. A terminal that
    records its input, or a screen share, is outside the tool.
- **A key nobody holds the secret of stays.** Nothing lists a node's keys or
  removes one, and revoking needs the key's root, which was in the lost
  answer. Such a key opens nothing without its secret.
- **A revocation whose cleanup keeps failing ends in the dead letters.**
  The key is revoked and authenticates nothing from the moment `revoke` is
  stored. What it held, its role over the node and its place in the scene's
  group, is taken away by named steps for that event, by the request and
  by the event's notice. After about 20 failed notices the notice is moved
  to `event-dead-letters`, where nothing alerts anyone, and the key's
  principal keeps whatever was not yet taken: a place among the group's
  admins if it was promoted. No token can use it, since the key is the
  principal's only way in. `key.revoke` sent again with the key's root
  finishes it, and so does the notice sent again.
- **A key revoked by an earlier version of `key.revoke` cannot be revoked
  again.** Its `revoke` event names no cleanup, so a second `key.revoke`
  fails with a 500 and takes nothing away. Development data from before
  this is reset, not repaired.
- **A key's setup that keeps failing ends in the dead letters.** After about
  20 failed notices the `create` event's notice is moved to
  `event-dead-letters`, where nothing alerts anyone. That key keeps a
  principal with no roles or no `complete`, and no secret was answered for
  it.
- **A dead letter is found only when the owner looks.** `yarn dead-letters
  check`, run by the owner after every deploy and once a day
  (`docs/DEVELOPMENT_SETUP.md`, "Dead letters"), is all that finds one, for
  every command and projection of every service. A day missed is a day a notice sits
  unseen, and after 31 days it is dropped. The check is one pull, and
  Pub/Sub may give a pull nothing while something is there, so one check
  that finds nothing does not show the dead letters to be empty: the
  backlog that `yarn stress-evidence` reads does. An alert on that backlog
  would close this.
- **The dead-letter tool has not been run against the cloud.** How `gcloud`
  prints a pull, the attribute a dead letter names its subscription in and
  the command that gives one back are from Google's documentation. It
  takes a dead letter off only after `gcloud` exits well from publishing
  it, so a wrong reading should show as a refusal or a notice sent twice,
  not as one lost. A notice sent again goes to every procedure on its
  topic, and each has to be safe to run twice, as the build's event steps
  check for commands.
- **A projection's dead letter is taken off without the view being read.**
  `yarn dead-letters replayed` takes one off once it has read that the
  serving revision answered a replay after the dead letter was moved and
  that the projection's replay, play and view store queues are empty. It
  cannot read the view's rows: they are behind a gateway that answers a
  signed-in session of the row's groups, and nothing gives the owner's
  `gcloud` a read of a view. Empty queues also do not show that every play
  was done: a task that ran out of its 200 tries is deleted and leaves its
  queue empty too. A service built with `@blossm/cli` `0.0.1998` writes one
  `cloud_task_terminal_failure` line to its log when that happens, which
  the tool does not read. So a replay that lost work looks done to the
  tool, and the owner's own look at the view, or at the log for that line,
  is what would find it. A read of a view for the owner, or the tool
  reading that line, would close this.
- **Sending `key.create` or `connection.open` again makes another.** Each call
  makes a new key or a new connection token, whatever idempotency value is
  sent. A caller who never got its answer and asks again leaves an unused key
  behind, which nobody can use.

## Node

- **Each run of the stress canary leaves nodes nobody verifies.**
  `tools/stress/canary.mjs` registers 9 nodes a run, and never more than
  20, under `stress-<run tag>-*.e2e.example.com`, each with a
  principal and a group. It deletes each node's scene. The node, its
  principal and its group stay, as nothing removes one. An unverified node
  makes no keys.
- **`node.verify` tells a node's admins the network it was registered
  for.** Its answer names the network, verified or not. Only an admin of the
  group of the node's own scene reaches the command, the same caller its
  refusal already names the DNS record to, and the record that names the
  node is public under that network. Nobody else is told, and nothing but
  the network is.
- **A node's verification never expires.** `node.verify` checks the DNS
  record once. A domain that changes hands keeps its old node verified, and
  that node keeps making keys, until someone removes it.
- **A network name is lowercased and otherwise kept as written.**
  `example.com` and `example.com.` can each be registered, and each verifies
  against the same domain's DNS. Only that domain's owner can publish the
  proof for either, so this gives nobody another's network.
- **A node is the caller's to find again.** `node.register` works a node's
  root out from the session and the idempotency value the caller sends. A
  caller that never got its answer and asks again with another value, or
  from a new session, registers another node, scene and group. Nothing
  lists a session's nodes or removes one. A node nobody verifies makes no
  keys.
- **The idempotency value of a registration is kept only as a hash.** The
  command writes it nowhere. The runtime (`@blossm/create-event` 0.0.58 and
  later) makes each event's idempotency key a SHA-256 of the value with the
  event's root, action and payload, so the value can't be read back from the
  node's `register`. A short or guessable value can still be found by trying
  values, so a client should send a random one, such as a uuid. A procedure
  holds the hash once it is next deployed.
- **A node's registration that keeps failing ends in the dead letters.**
  After about 20 failed notices the `register` event's notice is moved to
  `event-dead-letters`, where nothing alerts anyone. That node has no scene
  and no `complete`, nothing was answered for it, and `node.verify` refuses
  it. Asking again with the same value tries the work again.
- **A session's old token can register a node as someone new.** A session
  that was given a principal by one registration, and then registers with
  another value using the token from before, which names no principal, is
  given a second principal by `scene.register`, which the session then
  holds in place of the first. This was so before registration took a
  value. A browser replaces the cookie, so it takes a client that kept the
  old one.
- **On a local network no DNS is asked.** With `NODE_ENV` set to `local`,
  `node.verify` verifies any node that calls it.
- **A node registered before verification existed** must verify before it
  can make another key. Keys it already holds keep working.
