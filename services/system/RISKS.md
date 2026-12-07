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
- **An updates token can outlive its access token by a moment.**
  `create-token` works out the hour, or the time the access token has left,
  before it fetches the signing key, and that time is counted from after the
  fetch. The updates token expires later than its bound by however long the
  fetch took. Working the time out after the key is fetched closes it.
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

- **A revoked key's open connection is ended by the gateways, not here.**
  Revoking stops the key authenticating at once. A connection token it opened
  earlier is refused by the gateways' key check on every strict route, from
  `@blossm/cli` `0.0.1966`. Gateways deployed with an older CLI let such a
  token pass routes with `privileges: none` until it expires, up to 90 days.
- **A key's state is read only from inside this deployment.** The
  `key.state` fact returns the stored hash of the secret, so it is on no
  gateway: a node sees its secret once, in the answer to `key.create`.
  Putting the fact on a gateway again would hand that hash to anyone the
  route lets in. A gateway whose core network is another network has no way
  to read it, so key sign-in there does not work.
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
- **A key nobody holds the secret of stays.** Nothing lists a node's keys or
  removes one, and revoking needs the key's root, which was in the lost
  answer. Such a key opens nothing without its secret.
- **A key's setup that keeps failing ends in the dead letters.** After about
  20 failed notices the `create` event's notice is moved to
  `event-dead-letters`, where nothing alerts anyone. That key keeps a
  principal with no roles or no `complete`, and no secret was answered for
  it.
- **Sending `key.create` or `connection.open` again makes another.** Each call
  makes a new key or a new connection token, whatever idempotency value is
  sent. A caller who never got its answer and asks again leaves an unused key
  behind, which nobody can use.

## Node

- **A node's verification never expires.** `node.verify` checks the DNS
  record once. A domain that changes hands keeps its old node verified, and
  that node keeps making keys, until someone removes it.
- **A network name is lowercased and otherwise kept as written.**
  `example.com` and `example.com.` can each be registered, and each verifies
  against the same domain's DNS. Only that domain's owner can publish the
  proof for either, so this gives nobody another's network.
- **A node is written after its scene, through a queue.** `node.register`
  has `scene.register` write the scene and its group first. If the node's own
  event were then lost after its retries, a scene and a group would exist for
  a node that does not. Sending `node.register` again makes another node,
  scene and group, whatever idempotency value is sent.
- **On a local network no DNS is asked.** With `NODE_ENV` set to `local`,
  `node.verify` verifies any node that calls it.
- **A node registered before verification existed** must verify before it
  can make another key. Keys it already holds keep working.
