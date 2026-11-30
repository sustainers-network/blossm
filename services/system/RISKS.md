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

## Node

- **A node's verification never expires.** `node.verify` checks the DNS
  record once. A domain that changes hands keeps its old node verified, and
  that node keeps making keys, until someone removes it.
- **A network name is kept as it was written.** `Example.com`, `example.com`
  and `example.com.` can each be registered and each verify against the same
  domain's DNS. Only that domain's owner can publish the proof for any of
  them, so this gives nobody another's network.
- **On a local network no DNS is asked.** With `NODE_ENV` set to `local`,
  `node.verify` verifies any node that calls it.
- **A node registered before verification existed** must verify before it
  can make another key. Keys it already holds keep working.
