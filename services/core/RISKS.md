# Known risks in the core service

Things this service knowingly leaves open, and why. Each entry says what could
happen, who could cause it, and what would have to change for it to matter.
Add to this file whenever a fix leaves something behind; remove an entry when
it is closed.

## Session

- **A scene's subject can add a key to a token.** `change-scene` writes the
  subject under its own domain name. It can never replace anything the token
  already holds, but a subject named for a key the session lacks (`account` on
  a session with no account, say) would add it. Only a command inside this
  network can register a scene, since `scene.register` is not on a gateway.
  Putting it back on a gateway reopens this.

- **An account merge that has gone stale costs the code.** The merge is
  worked out when `save` is called and written when the code is answered. If
  the session's principal gained or lost anything in between, the merge is
  refused: the answer fails with 412 after the code is used up, and `save`
  has to be called again.
- **The merge is not one write.** The roles move in one write to the
  principal store. The group memberships follow from a queue, so for a
  moment the account's principal holds a group's role without being listed
  as its member.
- **A token's `sub` stays the first principal the session had**, also after
  the session takes an account's principal. Nothing decides anything from
  `sub`; code that starts to would read the wrong principal.

- **Two commands on one session at the same moment: one answers 412.**
  Every session event is numbered, so the second to arrive is refused and
  can be sent again. That is what stops two of them from both landing.
- **`terminate` and `change-scene` skip the gateway's session checks.** They
  are routed with `protection: context` so that a session in a deleted scene
  can still leave it and log out. Each refuses a terminated session itself; a
  command added to that gateway the same way must do so too.
- **The session gateway's source routes more than is deployed.** Do not
  redeploy it before everything in `docs/SESSION_START_DEPLOYMENT.md` exists.

## Scene

- **Scenes can't be registered from outside.** `scene.register` is internal.
  A client that needs a scene gets one through the command that owns its
  subject, such as `node.register`.

## Challenge

- **A caller can tell whether an email has an account.** `challenge.issue`
  answers "This email isn't recognized." for an unknown email. Hiding that
  means answering unknown emails exactly as known ones, which changes sign-in
  and sign-up.
- **Sign-in codes are limited per caller, and a caller is an address.**
  One address gets five requests per email in fifteen minutes; an email gets
  twenty from everyone together. Someone with four or more addresses can
  still use up an email's twenty and lock its owner out for the window, have
  it sent twenty codes, or try twenty passwords against it. A rate limit at
  the edge is what bounds that.
- **The per-caller limit only works behind a gateway that passes on one
  address.** A gateway that passes on a whole forwarding header gives this
  command a list, which it treats as no address: the limit is then five per
  email from anyone, and one caller can lock an owner out.
- **Callers that arrive through another network's gateway share that node's
  address**, and so one caller count.
- **Request counts are never removed.** There is one small aggregate per
  email and per email and address pair.

## Account

- **Whoever holds a session on an account with no password can set one, for
  good.** `set-password` acts on the account in the caller's token and needs
  nothing else. Treat a stolen session on such an account as a stolen account.
- **A password can't be changed or reset.** No command does either.

## Group

- **A node's key can list any group's members** through the
  `group.principals` fact, if it knows the group's root. Projections on other
  networks need this to know whom to push updates to. Sessions are answered
  only for groups they are in.
- **A member removed while their request is in flight can get one more
  answer** from the `group.principals` fact.
- **The `group.principals` fact treats a request with no context as
  internal.** That holds while its gateway route stays protected.

## Principal

- **Two scene admins who remove each other at the same moment can leave a
  scene with no admin.** Each removal is checked against the state before the
  other lands. An admin can't remove their own role, which is the only guard.
- **A scene token stops working when its principal leaves the scene's group,
  a moment after the removal.** Every request made with a scene token asks the
  scene's `deleted` fact, which now also reads the group. The removal is
  written through a queue, so the token keeps working for the second or two
  that takes. The request is refused with a 401, which ends the session: the
  person starts a new one. Each such request costs one more read of the group.

## Token signing keys

- **Every enabled ML-DSA version of a token key is trusted.** A token names
  the key version that signed it, and a gateway accepts any version that is
  enabled. Whoever can add a version to `jwt/access`, `jwt/challenge` or
  `jwt/updates` and sign with it can mint tokens, which is already true of
  anyone who can sign with the current one. Keep signing and key
  administration on those keys to the identities that need them.
- **Disabling a key version takes up to five minutes to revoke its tokens.**
  Signers and verifiers remember a key for five minutes. A token signed by a
  version disabled a moment ago is still accepted until then.
- **The `public-key` fact asks Cloud KMS for each version number it has not
  seen in five minutes.** It is public, so anyone can make it ask for numbers
  that name nothing. Each instance remembers 100 answers and version numbers
  stop at six digits, so the cost is one cheap KMS read per request at worst.
  It would matter if those reads met the project's KMS quota, which would
  delay real verifications; a rate limit in front of the fact gateway closes
  it.
- **The build identity can replace or delete secrets and roles files.** A
  deploy grants each procedure read of the buckets it uses, so the build
  identity holds `roles/storage.admin` on the secrets and roles buckets.
  Whoever controls a build can swap a secret or a roles file, or remove one.
  It could already read the secrets, since it administers their keys. Object
  versioning on both buckets lets a changed file be restored, though the same
  identity can delete old versions.
