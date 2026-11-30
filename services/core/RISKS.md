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

- **An account merge is worked out when `save` is called and applied when
  the code is answered**, up to three minutes later. A role or membership
  taken from the session's principal inside that window is still handed to
  the account's. Closing it means working the merge out at answer time.
- **A token's `sub` stays the first principal the session had**, also after
  the session takes an account's principal. Nothing decides anything from
  `sub`; code that starts to would read the wrong principal.

- **Logging out right after signing in or changing scene can answer 412.**
  `terminate` writes a numbered event. The events `upgrade` and
  `change-scene` write are queued, so for a moment the session's event count
  is behind. Asking again succeeds.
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
