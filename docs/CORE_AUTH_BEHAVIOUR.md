# How the core auth network behaves

One row for every command, fact, event store, projection and view store of the
core auth network, and through them every gateway route. A row says what the
code does today, read from the code, names the tests that bear on it, and
marks what none of them proves.

- **Scope.** `services/core`, `services/system`, `services/comms/domains/email`,
  `views`, and the `openid-configuration` and `jwks` facts with their gateway. Not `services/wallet`,
  `services/jb`, `services/shop` or the SMS command.
- **`ASSUMED`** marks behaviour that follows from the code and that no test
  proves. `Tests: ASSUMED` means the row has no test at all. The `Assumed` part
  of a row lists what its tests leave out.
- **`unknown`** means the code read for this page does not settle it.
- **What a row leaves open on purpose** is in the service's `RISKS.md`, named
  in the row's `Risks` part. This page does not repeat it.
- **`npm run check-behaviour`** fails when a procedure or route has no row or has
  two, when a row is not called what its procedure is, when a route is on the
  row of another procedure, when a route passed to another network has
  neither a row nor a listing in the check, when a row lacks a part, when a
  named test is not an e2e scenario or a test of the row's own procedure, and
  when a `RISKS.md` section is named by no row or a row names one that is not
  there. It cannot tell whether a row or a risk is
  true: change both in the same pull request as the behaviour.

A row's heading is its id: `C` command, `F` fact, `S` event store,
`P` projection, `V` view store, then whichever of service, domain, context and
name the procedure has. The check works the id out from the procedure.

## Rules every row shares

Read from the Toolbox packages as they are at Toolbox source
`31497c960c5f20c7cb81c881069630882e659abc`, the release `@blossm/cli`
0.0.2020 came from. None of this is tested in this repository except where an
end-to-end scenario is named. The CLI pinned here fixes which versions of
those packages a service is built with: a generated build installs, from a
frozen lock, the versions that release resolved for its kind, and a
procedure's own packages from its `package-lock.json`. A rule holds for
a service only once it has been built again and deployed with the packages of
that source. What is deployed, and with which versions, is not recorded here.

**Addresses.** A command route is `POST https://c.<domain>.<service>.<network>/<name>`
with a JSON body of `payload`, `headers.issued`, and optionally
`headers.idempotency` and `root`. A fact route is
`GET https://f.<domain>.<service>.<network>/<name>/<root?>`, and
`/<name>/stream/<root?>` for a stream. A view route is
`GET https://v.<context>.<network>/<name>/<id?>`, or `v.<network>` for a view
with no context.

**Who a route lets in.** A row's `Caller` gives the route's settings.

- `strict` (the default): the request needs a valid token of the route's key
  (`access` unless the row says otherwise) as a cookie or a bearer header, or
  it is answered 401. Then, on every request and with nothing remembered: a
  terminated session is answered 401, a deleted scene or a principal no longer
  in the scene's group 401, a revoked key 401. A session that came from a
  key, whose token names it as `origin`, is answered 401 once that key is no
  longer good: on this network the gateway reads the key's `state` fact, as
  for a token that holds a key, and a gateway of another network asks this
  one's `key.valid` route with the caller's own token. Only a 200 holding
  `valid: true` and nothing else lets the request through, only
  `valid: false` is a 401, and any other answer or a failure to ask is a
  500. Proven for sessions, scenes and keys by
  `tools/e2e/scenarios/1_visitor.mjs`, `4_team.mjs` and `5_node.mjs`. The
  origin check is proven by none of them.
- A signed token whose claims are missing or of the wrong type, such as no
  audience, is refused as bad credentials, 401.
- `context`: a token is read if one is sent and valid, and is never required.
  None of the checks above run. A token that is refused (none, malformed,
  forged, expired, for another audience: every 401) is left out and the
  request goes on with no caller. A token that could not be checked, such as
  when the public key cannot be fetched, fails the request with that error,
  5xx, and it does not go on as if nobody had called. `session.start` checks
  a token's key itself, see its row.
- `vouched`: beside the user's token the request carries one this network
  issued to a node. That token must hold a connection and a key and name a
  network, and the user's token the same network, or 403.
- `none`: no token is read.
- A route a gateway of another network only passes on to this one, kept by
  a key other than `access` and with `none` or `context`, is not checked by
  that gateway: it has no such key, so it sends the token on as it came,
  with no context or claims read, and this network's gateway checks it. The
  stock case is another network's `challenge.answer`. No gateway here
  passes a route on, so every row below is checked as it says. Proven by
  Toolbox's own tests and against no second network.
- `privileges` other than `none`: the caller's roles are looked up and weighed
  against the role files, and a caller without the privilege is answered 403.
  The lookup is remembered for five minutes per principal and group. With
  `context: group` and `subject: node` the roles are those in the token's
  group, and the token's scene has to be of a node on this network.
- A procedure that lists `contexts` answers 403 when the token lacks one of
  them. A command with `root: true` answers 400 without a root.
- Only the parts of a token's context that are on this network or the core
  network reach a procedure. The rest are dropped by the gateway.

**Who a caller is.** A command gateway names each request's caller with a
keyed hash of the address it came from (`@blossm/caller-hmac`: HMAC-SHA-256
under the secret `caller-hmac-key`, an IPv4 address whole and an IPv6
address down to its /64), as 64 lowercase hex characters. That name is the
request's `tx.callerHmac`, what a command is handed as `callerHmac`, and what
the events the request writes keep in their `tx`. The address itself is
handed to no command and kept in no event, count or view. A request whose
address can't be read has no name. Where a row counts requests "by one
caller" it counts by this name, and requests with no name share one count.
So every address of one IPv6 /64 is one caller, and someone reaching the
network over IPv4 and over IPv6 is two.

**What a command answers.** 202 when it submitted events, with `_id` and `_tx`
in the body. 200 when it has a response and no events. 204 with neither. A
command that writes its own events before it answers, so that it can answer
for a number another writer took, sets its own status and its body has no
`_id` or `_tx`: `session.upgrade`, `scene.register`, `scene.delete`,
`node.register`, `node.verify` and `challenge.answer`. Tokens
are set as cookies named after their type (`access`, `challenge`), `HttpOnly`,
`Secure`, `SameSite=Lax`, on the token's network, expiring when the token
does. A revoke clears the cookie.

**How events are written.** An event with a number (`correctNumber`) is written
before the command answers, and its store refuses a number already taken with
a 412. The commands named above do not pass that 412 on when the writer that
took the number was doing the same work: each reads again, answers from what
is there if that is what it was asked for, and otherwise checks everything
again before it writes at the next number, three times at most. A store that gets only unnumbered events from a command is queued: the
command answers once the queue has accepted them, not once they are written.
Numbered stores are written first, and the queued ones only after those
succeed. Nothing undoes one store's write when another fails. What a command
does after its events (`thenFn`) is not retried if the service stops.

**A queued task.** Every queue a deployment makes, of a command, an event
store, a projection or a view store, is given one policy when it is made and
again at each deploy: a task that fails is sent again after 10 seconds, then
double that each time up to an hour, 200 times in all, about 8 days, and is
then deleted. Every attempt is in the queue's log. Cloud Tasks keeps no dead
letters. When the last attempt fails, a service that is not public writes one
line of JSON to its log, `cloud_task_terminal_failure`, with the queue, the
task, the status and the route's pattern, and no body, query, token or
address. It shows the loss and brings nothing back, and it is a hint: whoever
may call the service can write the headers it goes by.

**Idempotency.** An event's key is a hash made from the caller's
`headers.idempotency`, the event's root when the command gives one, its action,
domain and service, the procedures on its path and its payload. A store drops
an event whose key it already holds. With no `headers.idempotency` a random
value is used, so a retry writes again. A command that makes a new root, id or
timestamp on each call is not made idempotent by the header: each row says.

**After an event is written.** Its store publishes it, at least once, and may
publish it twice. A projection reads the whole aggregate again on each notice,
and sends each write and removal with a mark: the number of the root's last
event, and the generation of the play, 0 for a notice's and a replay's own
for a replayed root's. The view store takes a mutation only when its mark is
later than the row has from that root, and remembers a removed row's mark.
So a notice played twice, late or out of order, two plays of one root that
overlap, and replays that overlap them and each other, leave the row a clean
replay gives (`tools/test/projection_stress.test.mjs`). A lost row comes back
by a replay, not by a notice sent again. Limits: `views/RISKS.md`.

**A command that runs on an event.** A command that lists `events` in its
`blossm.yaml`, as a projection does, is also run for each such event that is
saved: Pub/Sub pushes the event's notice to the command, which reads that
exact event from its store. Notices come at least once and in no order. The
command finishes by returning one event of its own, which the runtime stores
as the step `complete` for that source event and keeps once; a notice that
arrives after it is stored is answered 204 without the command's code running.
A notice is answered 204 only once `complete` is stored. Until then it is sent
again, after 10 to 600 seconds, and after about 20 failed attempts it is moved
to the `event-dead-letters` topic, where nothing alerts anyone. A projection's
notices are delivered the same way, and a deploy sets that delivery again on
a subscription that is already there. A failure is
logged with the rule, the event's hash, the status and the error's type and
code, never its message. The build of such a command saves the event of each
`event` step, pushes its notice four times, two of them at once, and then runs
the work again with the completion hidden.

**Limits that hold everywhere.** A view read returns 50 rows unless asked,
10,000 at most. The size of a JSON body is whatever the framework's parser
allows by default (100 KiB, as reported in the hardening review of 2026-12-07):
it is not set anywhere in this repository. No route has a rate limit except
where a row says so.

**When something a command depends on fails.** Unless a row says otherwise, an
error from a store, a fact, another command, KMS or a secret is thrown before
the command submits its own events, and the caller gets an error. The status
the caller sees for such an error is unknown.

## Session

### C.core.session.start

- Procedure: `services/core/domains/session/commands/start`
- Route: `services/core/domains/session/command_gateway#start`
- Caller: anyone. `protection: context`, so no token is needed. A valid access
  token, if sent, only lends its network to the new token, and lends another
  network only while the key that network's sessions come from is good.
- Input: `device.type` (mobile, desktop, tablet), `device.platform` (ios,
  android, browser), `device.agent` (string, max 512 characters). Nothing is
  added to the device: the caller's address is not kept.
- Preconditions: a key is checked when the token's context has a `key`,
  whatever its value (a node's connection), or names a network other than
  this one. The key checked is the context's `key`, or with none its `origin`
  (a session that a connection's start, or one after it, made). The
  `key.valid` fact is asked about it on every such start, with nothing
  remembered, and has to answer that it is valid, or 401 "This key isn't
  valid.": for a key that is revoked, was never made or has no root, for one
  whose node's scene is deleted or whose principal is out of that scene's
  group, and for a token of another network that names neither, all alike. A start with no
  token or with one of this network and no `key` is not checked. A key made,
  its connection opened, sessions started from the connection and from the
  sessions it started, signed in or not, and the key revoked, its scene
  deleted or its principal put out of the group are run with the real
  commands and facts in `tools/test/concurrent_runs.test.mjs`.
- Result: 202. Body: `context` (network, session, device, and for another
  network `origin`: the checked key's root and nothing else),
  `receipt.session`, `accessToken` (15-minute ML-DSA-65 Bearer JWT signed with
  the newest enabled version of `jwt/access`, issuer `f.<network>` over HTTPS),
  `expiresIn` (`900`), `tokenType` (`Bearer`), and `refreshToken` for
  non-browser devices. Cookie `refresh`: a single-use 90-day opaque secret
  (`HttpOnly`, `Secure`, `SameSite=Strict`), stored only as its SHA-256 hash.
- Events: `start` on a new session root, numbered 0, in core.session.
- Timing: the event is written before the answer. The `sessions` view shows
  the session through its projection, within 30 seconds in the e2e run.
- Idempotency: none. Each call makes a new root, so a retry starts another
  session.
- Concurrency: does not arise, the root is new.
- Failure: if signing fails nothing is written. If the store refuses, the
  token was signed and is never sent. If the key cannot be checked the error
  is thrown, and nothing is signed or written. If a token was sent and the
  gateway cannot check it, the request fails with a 5xx and starts nothing:
  it is not started as if no token had been sent.
- Tests: `services/core/domains/session/commands/start/test/unit/main.js`,
  `services/core/domains/session/commands/start/blossm.yaml`,
  `tools/e2e/scenarios/1_visitor.mjs`, `tools/e2e/scenarios/5_node.mjs`,
  `tools/e2e/scenarios/9_views.mjs`
- Assumed: a store failure after signing, a retry after an answer that never
  arrived, the token at the moment it expires. Nothing limits how many
  sessions one caller starts.
- Risks: `services/core/RISKS.md` (Session, Token signing keys, Retries),
  `services/system/RISKS.md` (Key and connection)

### C.core.session.save

- Procedure: `services/core/domains/session/commands/save`
- Route: `services/core/domains/session/command_gateway#save`
- Caller: a session. `strict`, `privileges: none`, needs `session` in the
  token.
- Input: exactly one of `email` (an email, lowercased) alone, or `username`
  (string, lowercased) with `password` (string). Which is decided by the
  fields that are sent, whatever they hold: anything else, an email with a
  password or with an empty or null username among them, is 400 with
  `reason: sign-in-form` before anything is read. A field of the wrong type
  is 409 from the framework's validation.
- Preconditions: for an email, those of `challenge.issue`, and none of its
  own. No password is taken or checked. For a username, those of `challenge.password`: this command
  refuses nothing of its own.
- Result: for an email, the status of `challenge.issue`, 202. Body:
  `receipt.challenge` and nothing else, whether or not the email has an
  account, whether that account was registered with it or given it by
  `account.add-email`, and whatever account the session has. Cookie
  `challenge`. Nothing about the account is written until
  the code is answered. A session whose principal is an account's is
  answered the same 202 for every address, and no address is looked up: the
  answered code gives it the account it has, see Risks. For a username, whatever `challenge.password`
  answers, passed on: 202 with `receipt.account`, the new `context` and
  cookie `access`, and no challenge. For a username whose account asks for
  a second proof, what `challenge.password` answers then: 202 with
  `receipt.challenge`, `required.method: email`, cookie `challenge`, and no
  `context` or access token. An email whose account asks for one is
  answered as any other email here: the answered code is what says a
  password is needed, see `challenge.answer`.
- Events: none of its own. It works out the events the challenge, or the
  password's proof, will carry. For a session whose principal is an
  account's: none, and an upgrade to that account, whatever the address.
  For a new email: account `register` with no password, on a root worked
  out from the email's HMAC (SHA-256 of `account.identity`, `email` and the
  HMAC, shaped as a uuid), numbered 0, with the account's own reference,
  then principal `add-roles` (AccountAdmin)
  and principal `set-subject`. An email is known when an aggregate of
  core.account holds its HMAC: the account registered with it, or the claim
  `account.add-email` had written, which names the username account that
  is then read. For a known email: principal `add-roles` on the
  account's principal when it lacks a role the session's principal holds, and
  a numbered principal `remove-roles` on the session's principal, both for
  every role but those in a group. Beside them, as `groupTransfers`, each
  group the session's principal holds a role in, with who gives the place
  up and who takes it: no event, since `group.change-principals` owns who is
  in a group and is asked to move the place once the challenge is answered.
  For a username, from a session with a principal of its own that is no
  account's: the same events and groups as for a known email, worked out by
  the same function and passed to `challenge.password`. The account is read on the root worked out
  from the username, before the password is compared, and nothing is
  written. For an email that has an account, the
  challenge is also passed that account's reference (`options.account`).
  Whether the account asks for a second proof is not read here:
  `challenge.answer` reads it when the code is accepted, and then signs
  nobody in, with what the challenge carries going on to the second
  challenge. None when the username has no account, when the account's setup
  has not finished, or when the session's principal is the account's
  already.
- Timing: calls `challenge.issue`, or `challenge.password`, and waits for it.
  See those rows.
- Idempotency: none for an email. Each call issues another challenge and
  counts against the email's limits. For a username, that of
  `challenge.password`.
- Concurrency: two saves on one session each issue a challenge. A merge that
  has gone stale by the time its code is answered ends that answer with 409
  and `reason: stale-merge`, and `save` has to be called again. So does a
  password sign-in's, and the same username and password sent again are
  proved again with the merge worked out anew. Two sessions that sign up
  with one new email and both answer: the account's number 0 is taken
  once, so one account is registered, and the other answer ends as
  `identity-taken`, 409 with `reason: email-unavailable`, with nothing of
  its own written. Asking again signs that session in to the one account.
  Whether an email's account asks for a second proof is read when the code
  is answered, not when it is issued.
  All run at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: a failure reading the secret, the account or KMS is thrown before
  any challenge. Whatever `challenge.issue` or `challenge.password` refuses
  is passed on.
- Tests: `services/core/domains/session/commands/save/test/unit/main.js`,
  `services/core/domains/session/commands/save/blossm.yaml`,
  `tools/e2e/scenarios/2_member.mjs`, `tools/e2e/scenarios/3_strangers.mjs`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: two saves at once, a merge refused at an email's answer, an
  email save by a session that holds group roles end to end. That a known
  and an unknown email, or username, take the same time. The e2e scenarios have not been run against a
  deployment since this changed.
- Risks: `services/core/RISKS.md` (Session, Account)

### C.core.session.terminate

- Procedure: `services/core/domains/session/commands/terminate`
- Route: `services/core/domains/session/command_gateway#terminate`
- Caller: a session. `protection: context`, so the gateway does not check that
  the session is live or its scene still there. Needs `session` in the token,
  or 403. A token the gateway cannot check fails the request with a 5xx, not
  that 403.
- Input: none.
- Preconditions: the session is not terminated, or 400.
- Result: 202. The `refresh` cookie (`SameSite=Strict`) is cleared. From the
  next request every strict route refuses the old token with 401.
- Events: `terminate` on the session root, numbered, in core.session.
- Timing: written before the answer.
- Idempotency: none. The payload holds the time, so a repeat is a new event.
  It is refused all the same, with 400 once terminated.
- Concurrency: the command writes the event itself. When another command
  takes the session's number first (412), the session is read again and the
  write tried again, up to three times in all. A session the other command
  terminated is answered 400. A third 412 is the caller's to see.
- Failure: a store failure is thrown and the cookie is kept.
- Tests: `services/core/domains/session/commands/terminate/test/unit/main.js`,
  `tools/e2e/scenarios/1_visitor.mjs`, `tools/e2e/scenarios/4_team.mjs`
- Assumed: two commands on one session at once. An updates stream that is
  open when the session ends.
- Risks: `services/core/RISKS.md` (Session)

### C.core.session.change-scene

- Procedure: `services/core/domains/session/commands/change_scene`
- Route: `services/core/domains/session/command_gateway#change-scene`
- Caller: a session with a principal. `protection: context`, as for
  `terminate`, a token that cannot be checked included. Needs `session` and
  `principal` in the token, or 403.
- Input: `scene` (the scene's root).
- Preconditions: the principal holds a role in the scene's group, or 403. The
  scene is not deleted and the session not terminated, or 400. The scene's
  subject is not called by a name the token already uses, nor `scene`, `group`
  or `domain`, or 400. A scene that does not exist is 404.
- Result: 202. Body: `context` (naming the scene, its group, its subject under
  the subject's domain name, and `domain`, with the old scene taken out),
  `accessToken` (15-minute capped ML-DSA-65 Bearer JWT), `expiresIn`, and
  `tokenType` (`Bearer`). No cookie is set. It expires no later than the old
  token or 15 minutes from now, fixed before signing.
- Events: `change-scene` on the session root, numbered, in core.session.
- Timing: written before the answer.
- Idempotency: none in effect. A repeat with the same `headers.idempotency`
  and scene is dropped by the store and still answered with a new token.
- Concurrency: of two commands on one session at once, one is answered 412.
- Failure: if signing fails nothing is written.
- Tests: `services/core/domains/session/commands/change_scene/test/unit/main.js`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: two commands on one session at once. An updates stream opened in
  the scene that was left.
- Risks: `services/core/RISKS.md` (Session, Scene)

### C.core.session.upgrade

- Procedure: `services/core/domains/session/commands/upgrade`
- Caller: internal only, no gateway route. Called by `challenge.answer`,
  `challenge.password` and `account.register`, and by `scene.register` for
  a session with no principal, each as a step of the work it does for its
  own stored event. Needs `session` in the context.
- Input: an object of references to add to the session (`principal`,
  `account`), each with `root`, `service` and `network`.
- Preconditions: an empty payload does nothing and answers 204. A session
  that already holds every reference asked for is answered 202 and nothing
  is written, also once it is terminated. Otherwise, in this order: an
  `account` asked for is the one the session holds, if it holds one, or 409
  with `reason: session-has-account`; and the session is not terminated, or
  400 with `reason: session-terminated`. This is the one place a session is
  kept to one account, for every caller. A `principal` is not compared: see
  Risks.
- Result: 202. Body: the new `context`, which is the context sent with the
  references laid over it. No token: it signs nothing and holds no key. Its
  callers ask `session.access` for the token afterwards.
- Events: `upgrade` on the session root, numbered, in core.session. None
  when the session already holds the references.
- Timing: written before the answer.
- Idempotency: a repeat with the same references writes nothing more and is
  answered the same, whatever `headers.idempotency` it carries.
- Concurrency: when another writer takes the session's number between its
  read and its write, it reads the session again and decides again: the
  references are there now (the other writer was the same step, sent by a
  request and by its event's notice at one moment) and it answers 202 with
  no write; or the session has been given another account and it answers
  409; or the session is terminated and it answers 400; or it writes
  at the next number. So of two accounts given to one session at one
  moment, one is written and the other refused. A third refusal is answered 412. Run both ways at one
  moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: a store failure is thrown, and the caller's step is tried again.
- Tests: `services/core/domains/session/commands/upgrade/test/unit/main.js`
- Assumed: the generated suite against a real store, which only a build
  runs. The same step sent twice at one moment against a real store (the
  tools test runs it over the released store handlers and a model of the
  database).
- Risks: `services/core/RISKS.md` (Session)

### C.core.session.access

- Procedure: `services/core/domains/session/commands/access`
- Caller: internal only, no gateway route. Called by `challenge.answer`,
  `challenge.password`, `account.register`, `scene.register` and
  `node.register`, each once the session's upgrade
  and its own `complete` are stored. Needs `session` in the context.
- Input: no payload. The context to sign is the context of the request, and
  the claims of the token being replaced are its claims (`iss`, `aud`, `sub`,
  `exp`).
- Preconditions: the session is not terminated, or 400. The `principal` and
  the `account` in the context are each the one the stored session holds, by
  root, service and network, and neither is there when the session holds
  none, or 403.
- Result: 200. Body: `context`, `accessToken` (short-lived ML-DSA-65 Bearer
  JWT capped to 15 minutes and never outliving the caller's `exp`),
  `expiresIn`, and `tokenType` (`Bearer`). No cookie is set.
- Events: none. It writes nothing.
- Timing: nothing is written. The session is read once, before signing.
- Idempotency: a repeat is answered with a new token for the same context
  and expiry.
- Concurrency: none of its own. A session terminated or changed after the
  read still gets this one token.
- Failure: if signing fails the caller gets the error and can ask again.
- Tests: `services/core/domains/session/commands/access/test/unit/main.js`,
  `services/core/domains/session/commands/access/blossm.yaml`
- Assumed: the generated suite against a real store and key, which only a
  build runs. Claims whose `exp` has passed are signed as they are, and the
  token is refused wherever it is used.
- Risks: `services/core/RISKS.md` (Session)

### C.core.session.refresh

- Procedure: `services/core/domains/session/commands/refresh`
- Route: `services/core/domains/session/command_gateway#refresh`
- Caller: a session holding a single-use opaque refresh token (`protection: opaque`,
  `key: refresh`), delivered via `SameSite=Strict` cookie or `Authorization: Bearer`.
- Input: none in payload. Token arrives as `s_<sessionRoot>_<secret>`.
- Preconditions: token matches `s_<root>_<secret>`, session exists and is
  neither terminated nor compromised, refresh token is not expired, and its
  SHA-256 hash matches `state.refreshHash` (401 otherwise). If the hash matches
  an entry in `state.previousRefreshHashes`, reuse is detected: `compromise`
  (setting both `compromised` and `terminated`) is written numbered and 401 is
  thrown. Sessions with an `origin` key re-check `key.valid`.
- Result: 202. Body: reconstructed `context` (including active non-deleted
  scene metadata), fresh 15-minute ML-DSA-65 `accessToken`, `expiresIn` (`900`),
  `tokenType` (`Bearer`), and `refreshToken` when `tokenSource` is not `cookie`.
  Cookie `refresh` is rotated (`SameSite=Strict`, 90-day TTL).
- Events: `rotate-refresh` (or `compromise` on reuse detection) on the session
  root, numbered, in core.session.
- Timing: written before the answer.
- Idempotency: none; each call rotates the refresh secret. A concurrent second
  call with the same secret gets 412 or triggers reuse detection after rotation.
- Concurrency: numbered against `lastEventNumber + 1`; two concurrent refreshes
  with the same token cannot both succeed. Once reuse is detected, a
  `compromise` write refused with 412 is tried again from a re-read number, up
  to three times in all, without checking the hashes again. It stops with no
  second write when the re-read session is gone, compromised or terminated.
  Every one of these ends in 401; a third 412 is thrown as it is.
- Failure: signing failure throws before writing. Store failure throws and keeps
  the prior token active.
- Tests: `services/core/domains/session/commands/refresh/test/unit/main.js`,
  `services/core/domains/session/commands/refresh/blossm.yaml`
- Assumed: live refresh rotation through the gateway end to end.
- Risks: `services/core/RISKS.md` (Session, Token signing keys)

### C.core.session.delegate

- Procedure: `services/core/domains/session/commands/delegate`
- Route: `services/core/domains/session/command_gateway#delegate`
- Caller: an authenticated session with a principal (`strict`, `privileges: none`,
  needs `session` and `principal` in the token).
- Input: `agent` (non-empty string up to 256 chars), `scopes` (non-empty array
  of scope strings), optional `allowedRoots` (array of root IDs), optional
  `maxCost` (non-negative number), optional `expiresIn` (seconds, default 300,
  max 900).
- Preconditions: session is not terminated or compromised (400), the
  session's `credentialVersion` is not behind its account's unless this session
  made the credential change (400), context principal and account match the
  session store (403), the context holds no `key` or `connection` and any
  `scene` in it is the session's stored scene (403), RFC 8693 `act` chain
  depth is under 4 (403), and any caller `scopes`, `allowedRoots`, `maxCost`
  and `exp` are strictly attenuated (403 on escalation).
- Result: 200. Body: `accessToken` (short-lived ML-DSA-65 Bearer JWT carrying
  `act`, `scopes`, optional `allowedRoots` and `maxCost`), `expiresIn`,
  `tokenType` (`Bearer`), `act`, `scopes`, and any effective `allowedRoots` and
  `maxCost`. No cookie is set.
- Events: none. It writes nothing.
- Timing: reads the session aggregate once before signing, and the account
  aggregate once when the session holds an account. The expiry is fixed
  before signing (`expiresAt`), so signing latency cannot extend it.
- Idempotency: a repeat signs a fresh short-lived delegated token.
- Concurrency: none of its own.
- Failure: signing failure throws before answering.
- Tests: `services/core/domains/session/commands/delegate/test/unit/main.js`,
  `services/core/domains/session/commands/delegate/blossm.yaml`
- Assumed: live gateway scope and root enforcement on delegated calls.
- Risks: `services/core/RISKS.md` (Session, Token signing keys)

### F.core.session.terminated

- Procedure: `services/core/domains/session/facts/terminated`
- Route: `services/core/domains/session/fact_gateway#terminated`
- Caller: a session. `strict`, `privileges: none`, needs `session` in the
  token. Every strict gateway also asks it, internally, on each request.
- Input: none. The session is the token's.
- Result: 200, `true` or `false`.
- Failure: a store failure is thrown. A gateway that cannot get an answer does
  not let the request through.
- Tests: `services/core/domains/session/facts/terminated/test/unit/main.js`,
  `tools/e2e/scenarios/1_visitor.mjs`
- Assumed: what a gateway answers while this fact is down.
- Risks: none recorded

### S.core.session

- Procedure: `services/core/domains/session/event_store`
- Caller: the session commands and the facts that read sessions, inside the
  deployment. On no gateway.
- Input: actions `start`, `upgrade`, `change-scene`, `rotate-refresh`,
  `compromise`, `terminate`. Payload fields outside the schema (`terminated`,
  `compromised`, `network`, `origin`, `refreshHash`, `refreshExpires`,
  `refreshGeneration`, `previousRefreshHashes`, `scene`, `principal`,
  `account`, `device`) are dropped.
- Result: each action's payload is merged over the state.
- Failure: a number already taken is 412. An event whose key is held is
  dropped and answered as a duplicate.
- Tests: `services/core/domains/session/event_store/blossm.yaml`
- Assumed: growth. A session's aggregate is its latest daily snapshot plus
  every event since.
- Risks: `services/core/RISKS.md` (Session)

## Challenge

### C.core.challenge.issue

- Procedure: `services/core/domains/challenge/commands/issue`
- Caller: internal only, no gateway route. Called by `session.save`,
  `account.add-email`, `account.recover-password`,
  `account.enable-email-factor` and `challenge.issue-factor`, each of which
  passes the events and the upgrade the challenge is to carry, and
  `session.save` also the groups a place is to be moved in
  (`groupTransfers`), kept on the challenge beside its events. It reads no
  account and works neither out.
- Input: `email` (an email, lowercased), or none: a challenge with no
  email is counted, made, stored and answered as any other, and mailed to
  nobody, so nobody is told its code. `account.recover-password` asks for one
  when there is no address to mail. No password. `options.identity` names
  what the request is counted against in place of the email, for a caller
  that has to answer alike whether or not there is an address.
  `options.purpose` names what the code is for, which the mail says:
  `sign-in` when none is named, `recover-password`, `add-email` or
  `email-factor`. Any
  other is 400 before anything is counted. `options.required` is a second
  proof the answer is to ask for, stored with the challenge.
  `options.method` is how the challenge is answered: `email`, with the
  mailed code, when none is named, or `password`, for which nothing is
  counted, no code is made and nobody is mailed. Or `app`, a code of an
  authenticator app or a recovery code, for which likewise nothing is
  counted, made or mailed. `options.account` is the reference of the
  account a sign-in's second proof belongs to, stored as `factorAccount`:
  `session.save` passes it for an email that has an account, so that the
  answer reads what that account asks for, and it is passed with
  `method: app` and with `required.method: app` as the account a code of
  the app is checked against. `options.root` is a root
  the caller worked out, for a challenge that is the same one however
  often it is asked for. `options.flow` is where a sign-in's second
  challenge was counted, a root and an id, stored as `factorFlow`. Only
  `challenge.issue-factor` passes the last three. Options come only from the
  command that calls this one, never from a payload.
- Preconditions: in this order. The network of the caller's signed context,
  or this service's own when the context has none, is a domain in its
  standard written form, or 400 with nothing counted or mailed. Fewer than 5
  requests for this email by this caller in 15 minutes, and fewer than 20 for the email from anyone,
  or 409 with `reason: requests`. With no caller named the email alone is
  held to 5. With `options.identity`, the same limits on that identity, and
  the email's own counts are neither read nor written. Whether the email
  has an account is not asked.
- Result: 202. Body: `receipt.challenge`. Cookie `challenge`: a token good for
  one hour, signed with `jwt/challenge`, that carries the session's context.
  The code is six digits, kept as a hash, and expires after three minutes.
  With `options.root` of a challenge that is there already: 202 with the
  same receipt and a newly signed token for it, and nothing else done.
- Events: `request` on the count for the email, or the identity, and on the
  count for it and the address, numbered, written first. `issue` on a new challenge root,
  numbered 0, with `method`, the hashed code, the upgrade, the caller's claims, the
  carried events, `required` when a second proof is asked for, and, when there is an email, `delivery`: the sender, recipient, subject and message
  with the code, as one text encrypted with the `email/address` key. The
  subject is "Your sign-in code for <network>". The message is plain text:
  "<code> is your code to sign in to <network>.", then, only when the network
  is not this service's own, "<network> uses Blossm for sign-in.", then "If
  you didn't ask for this code, ignore this email and don't share the code.",
  with an empty line between them. That is a sign-in's mail. For
  `recover-password` the subject is "Your password reset code for
  <network>" and the first line "<code> is your code to replace the
  password of your account on <network>." For `add-email` the subject is
  "Your code to add this email to an account on <network>" and the first
  line "<code> is your code to make this email address the recovery and
  sign-in address of an account on <network>." For `email-factor` the
  subject is "Your code to turn on two-step sign-in for <network>" and the
  first line "<code> is your code to turn on two-step sign-in for your
  account on <network>: a password and a code sent to this email
  address." The other lines are the
  same. No mail names a username, an account or an address. The network is the one checked above,
  never a payload field. All in core.challenge.
- Timing: the counts are written before anything else. The `issue` event is
  written before the answer. This command mails nothing and calls no other
  command: `comms.email.send-auth-code` sends the mail because the event was
  saved, so the answer does not wait for the mail and does not say it was
  sent.
- Idempotency: none. Every call counts, makes a new root and a new code.
  With `options.root`, the first call does and every later one finds the
  challenge: one count, one code, one mail.
- Concurrency: requests at once compete for one count: the rest are answered
  412, with no code made. Two for one `options.root` that both found
  nothing compete for its number 0 as well: one writes the challenge and
  the other is answered 412.
- Failure: a refused request counts nowhere. A failure after the counts are
  written leaves them counted. If the `issue` event is not written, no mail
  is sent. If its notice is not published, the store publishes it later.
- Tests: `services/core/domains/challenge/commands/issue/test/unit/main.js`,
  `services/core/domains/challenge/commands/issue/blossm.yaml`,
  `tools/e2e/scenarios/2_member.mjs`
- Assumed: the store publishing a notice it
  failed to publish at first. The limits at the gateway, where the address is
  the one Google saw.
- Risks: `services/core/RISKS.md` (Challenge, Retries)

### C.core.challenge.answer

- Procedure: `services/core/domains/challenge/commands/answer`
- Route: `services/core/domains/challenge/command_gateway#answer`
- Caller: whoever holds the challenge token. `strict`, `privileges: none`,
  `key: challenge`, needs `challenge` in the token.
- Input: `code` (string) or `password` (string), each optional to the
  framework's validation. A challenge is answered with its code, unless it
  is the second challenge of a sign-in that began with a code
  (`method: password`), which is answered with the password of the account
  it signs in to, compared with the account's hash and wrong when over 72
  bytes. An answer of the other kind, or none, is a wrong one.
  A challenge with `method: app` is answered with `code`: six digits
  of the authenticator app of the account in `factorAccount`, or one of
  that account's recovery codes. `account.verify-authenticator` checks it,
  see that row, and a code it refuses is a wrong one here.
- Preconditions: for a challenge not yet answered, in this order, each refused
  with 409 and a `reason`. Not past its expiry (`expired`). Fewer than five
  wrong codes so far (`attempts`). The code matches (`wrong`). For a challenge
  whose answer was already accepted: fewer than five tries at picking it up
  so far (`pickup-attempts`, "This sign-in could not be recovered. Ask for a
  new code."), then the code matches (`wrong`). Its expiry and its count of
  wrong codes before the answer no longer matter, and the challenge token
  still has to be valid. For a challenge answered with a password the
  reasons are the same and the words say password or sign-in in place of
  code.
- Result: 202, for the first right code and for the same code sent again.
  The `challenge` cookie is cleared. When the challenge carries an upgrade:
  body `context`, and cookie `access` from `session.access`, for the session
  with the challenge's principal and account, expiring exactly when the token
  the challenge was issued for did. A merge that had gone stale is answered
  409 with `reason: stale-merge`, every time, and that answer does not clear
  the cookie: a new code is needed. A session that was given another
  account before this answer's upgrade is answered 409 with
  `reason: session-has-account`, every time: the session keeps its account.
  A session that ended before it is answered 400 with
  `reason: session-terminated`, every time. A challenge whose carried
  account events lost their place is answered 409, every time, with
  nothing of its own written and the cookie kept: with
  `reason: email-unavailable` ("This email isn't available. Ask for a new
  code.", never with the address) when another account was registered
  with the email or given it first, and with `reason: stale-account`
  ("This account changed after the code was sent. Ask for a new code.")
  when the account it was to change has changed since. A challenge that
  carries no upgrade, an added email's from the account's own session
  say, is answered 202 with no `context` and no token. A challenge that
  asks for a second proof (`required`) signs nobody in: its right code is
  answered 202 with `receipt.challenge` (the second challenge),
  `required.method`, and cookie `challenge` replaced by a token for that
  second challenge. A sign-in's mailed code is issued with no `required`
  and with the account it signs in to (`factorAccount`): that account is
  read when the code is found right, and a second proof it has by then,
  turned on before or after the code was mailed, is asked for in the same
  way, a code of its app (`app`) or its password (`password`). One it has
  turned off by then is not asked for. No `context`, no access token, and nothing the
  challenge carried is written. The same code sent again is answered with
  the same second challenge. Once that one can no longer sign anyone in
  (expired, five wrong answers, or ended in a refusal) the first is
  answered 409 with `reason: factor-spent` ("This sign-in ran out. Start
  it again."). An app's code or recovery code that another request
  used first is answered 409 with `reason: factor-replayed` ("This code
  was just used. Sign in again with the next one."), every time, with
  nothing the challenge carried written and nobody signed in.
- Events: `answer` on the challenge root, numbered, in core.challenge, with
  the time, its own number, the events the challenge carries, the upgrade,
  `required` when it asks for a second proof, and
  the claims kept from the token the challenge was issued for. For
  `method: app` also `factor`, the account event that records the code's
  use (`record-totp-step` with the step, or `use-recovery-code` with what
  the account keeps of the code; each with `factorChallenge`, this
  challenge's root) at the account's next number, and `proof`, a bcrypt hash
  of the code as sent, which is what the same code sent again is compared
  with. An event the challenge carries for that same account at that same
  number is numbered one later. Never the
  code or a password. A wrong code for an unanswered challenge writes a numbered `fail`
  there before it is refused. A right answer to a challenge that holds
  `factorFlow`, a sign-in's second, first has `challenge.requests` take
  that count back, which writes `release-request` there with only its id,
  and waits for it: the `answer` is written only once that is. A pickup
  and a notice's run take nothing back. Every request for a challenge already answered
  writes a numbered `pickup` there, with only a random `attemptId`, before
  its code is compared. Then, as steps: for `method: app` first
  `factor:<number>`, the code's use written to core.account at that
  number. When the number is taken (412) the account is read again: if it
  names this challenge the other run of this answer wrote the use; if the
  code can no longer be used (its step is not later than the last one
  accepted, the recovery code is no longer kept, the app is off, or the
  account's `authenticatorId` is not the one the use names: another app
  was set up since, which the code was never checked against) the
  answer ends as `factor-replayed` with no other step; otherwise the use
  is written at the account's next number, in a step named after it, as
  often as it takes. `carried:<service>.<domain>`
  for each store the challenge carries events for (core.principal first on a
  merge, where the session principal's `remove-roles` is numbered, then
  core.account), all of one store's events written together. Then
  `group-move:<group root>` for each group in the challenge's
  `groupTransfers`, a call to `group.change-principals` with
  `operation: move`, which gives the account's principal what the session's
  holds in that group then, its place on the list of admins too, and writes
  both principals their roles. A second run finds nothing left to move.
  `session-upgrade`, a call to `session.upgrade`. Last `complete` on the
  challenge root, not numbered so that a pickup cannot take its place and
  kept once by its step, with `source` (the hash of
  the `answer` event), `outcome` (`completed`, `next-factor`, `factor-replayed`, `stale-merge`,
  `identity-taken`, `stale-account`,
  `session-has-account` or `session-terminated`), the
  `session`, and the `principal` and `account` it was given. An answer
  that asks for a second proof writes no carried step and no
  `session-upgrade`: only `complete` with `outcome: next-factor`. No code, token,
  password or address is in any event or step.
- Timing: `answer` is written first. The command is then run for that stored
  event, see "A command that runs on an event": by the request, which waits
  for it, and by the event's notice from Pub/Sub. Whichever is second finds
  the work done. Only after `complete` is stored does the request call
  `session.access` and answer, or, for `next-factor`, call
  `challenge.issue-factor` and answer with what it gives. A notice signs
  nothing and makes no second challenge.
- Idempotency: the same code sent again writes no second answer: it uses
  one pickup, finds the stored answer by its number, finishes whatever work
  is left, and is answered with a newly signed token for the same session
  and expiry. Each step is kept once by its store. After five pickups, right
  or wrong, the sign-in cannot be picked up and a new code is needed.
- Concurrency: a right answer whose number is taken reads the challenge
  again. When another right answer took it, this one carries on from the
  stored answer and is answered the same, using no pickup. When a wrong
  guess took it, the expiry and the count of wrong codes are checked again
  and the answer is written at the next number; a third refusal is answered
  412. Wrong guesses at once use one attempt between them: only one is told
  it was wrong and the rest are answered 412. Of several requests at once
  for an answered challenge, one gets the next pickup number and has its
  code compared; the rest are answered 412 with nothing compared. The
  request and the notice of one answer write the same steps. A step of
  carried account events whose number is taken (412) is never tried again
  at another number. The run reads what holds the root that was to be new,
  numbered 0: nothing there means the account's own number was taken, and
  the answer ends as `stale-account`. A claim there that names this
  challenge's account means the other run of this same answer wrote the
  step, and this one carries on. Anything else there ends the answer as
  `identity-taken`. Both of a step's events are written together or not at
  all, so the loser leaves neither. The request and the notice of one
  answer read the same thing and so end alike, but for one case, see
  Risks. Two sessions that answer one app's code or one recovery code at
  one moment both store their answer, and both write the code's use at one
  number of the account: one is written and signs in, the other reads the
  account, finds the code used and ends as `factor-replayed`. A password
  replaced at that moment takes the number without using the code: the
  use is written at the next number and the sign-in goes on. Run both ways
  at one moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: if the answer or the failed attempt cannot be written, nothing else
  happens and the caller is not told whether the code was right. If anything
  after the answer fails, the request fails with nothing answered and the
  cookie kept; the notice is sent again until `complete` is stored, or until
  about 20 failed tries move it to the dead letters, and the same code sent
  again also carries on from where it stopped, at the cost of a pickup. If
  signing fails, everything is written, the request fails, the cookie is
  kept, and the same code gets the token. If the pickup cannot be written,
  the code is not compared. A stale merge writes nothing but `complete` with
  `outcome: stale-merge`, and an email taken or an account changed nothing
  but `complete` with `outcome: identity-taken` or `stale-account`. An upgrade refused because the session has another
  account, or has ended, writes `complete` with that as its `outcome` after
  the carried events, which are not undone, see Risks.
- Tests: `services/core/domains/challenge/commands/answer/test/unit/consumption.js`,
  `services/core/domains/challenge/commands/answer/test/unit/main.js`,
  `services/core/domains/challenge/commands/answer/blossm.yaml`,
  `tools/e2e/scenarios/1_visitor.mjs`, `tools/e2e/scenarios/2_member.mjs`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: Pub/Sub delivering the notice to the deployed command, and a
  notice that ends in the dead letters. The request and the notice at one
  moment against real stores (the unit test runs them over a model). Expiry
  at the exact moment (the unit test covers at and past it with a fixed
  clock). An app's code is in no generated step, see
  `account.verify-authenticator`; a recovery code is.
- Risks: `services/core/RISKS.md` (Session, Challenge, Account)

### C.core.challenge.password

- Procedure: `services/core/domains/challenge/commands/password`
- Caller: internal only, no gateway route. Called by `session.save` for a
  sign-in with a username and a password, with the caller's name passed
  on. Needs `session` in the context, or 403.
- Input: exactly `username` and `password`, both strings, or 409 from the
  framework's validation. The username is lowercased. Nothing else is asked
  of either: one that could never be an account's is answered as a wrong
  one. Beside the payload `session.save` may pass `events`, the merge of
  the session's own principal into the account's, to write once the
  password is found right, and `groupTransfers`, the groups that principal's
  place in is then moved. A gateway passes no such thing on.
- Preconditions: in this order. A place on the count of this username and
  the caller, from `challenge.requests`: fewer than 5 wrong passwords
  counted there in the last 15 minutes, or 409 with `reason: requests` and
  no password compared, the right one included, since finding it right
  would be a sixth comparison. A password holds its place while it is
  compared. Held and counted places together are never more than 5, so a
  request that finds the count full only of held ones waits for one, up to
  about 10 seconds, and is then answered the same 409, uncompared. A place
  whose password is found right is given back, so it is wrong passwords
  that are limited, see Events. Tries with no caller named share one count.
  The username is counted whether or not it has an account, and it has no
  limit of its own, see Risks. For a session that already proved a password:
  fewer than five tries at picking that up so far, or 409 with
  `reason: pickup-attempts`. Then the password matches the account's hash
  and is no longer than 72 bytes (bcrypt reads no further, so a longer one
  that starts with the right one would match: it is compared all the same
  and refused), and the account is the one the session proved, if it proved one, or 400
  with `reason: credentials` and "This username or password is wrong.": the
  same answer, body and status for a username nobody has, a wrong password
  and another account's right password. A username nobody has is compared
  with a fixed hash of the same kind and cost, so each of these does one
  comparison.
- Result: 202. Body: `receipt.account`, the new `context`, and cookie
  `access` from `session.access`, for the session with the account and its
  principal, expiring exactly when the caller's token does. No challenge
  cookie. The same username and password sent again by the same session
  gets the same, signed anew. A session that was given another account in
  the meantime is answered 409 with `reason: session-has-account`, and one
  that ended 400 with `reason: session-terminated`, each time it asks. A
  merge that had gone stale is answered 409 with `reason: stale-merge`, and
  the same username and password sent again are proved again. For an
  account with `twoFactor.enabled`, read when the password is found right:
  202 with `receipt.challenge`, `required.method: email` and cookie
  `challenge`, from `challenge.issue-factor`, which mails the account's
  address a code. For an account whose second proof is an authenticator
  app, `required.method: app`: nothing is mailed, the proof also holds the
  account's reference as `factorAccount`, and the second challenge is
  answered with a code of the app or a recovery code. No `receipt.account`, no `context`, no access token, and
  nothing is written or given until that code is answered by
  `challenge.answer`. The same username and password sent again are
  answered with the same challenge and no new mail.
- Events: none on a count by this command: `challenge.requests` writes
  them, see that row. It is asked first to `reserve` a place, which writes
  `reserve-request` on the caller's count and `request` on the count of
  everyone's tries at the username. For a session that already proved a
  password, a numbered `pickup` on its proof with only a random `attemptId`,
  before the password is compared. As soon as the password is compared and
  before anything else is written or answered: for a wrong one, an unknown
  username or one over 72 bytes, `commit` (`commit-request`: the place is
  counted), then the 400; for a right one, `release` (`release-request`:
  the place is gone). Each is waited for, and when it fails the request
  fails with it. A request that fails before its password is compared asks
  for `release` too. Nothing is taken back from everyone's count, or by a
  notice's run. Then `authenticate` on a
  root worked out from the session's root (SHA-256 of `password-auth` and
  the root, shaped as a uuid), numbered 0, with the time, its number,
  `method: password`, the upgrade (the account and its principal), the
  events it was passed, `required.method: email` when the account asks for
  a second proof, and the claims of the caller's token. Never the
  username or the password. After a proof that ended as `stale-merge`, the
  right password writes another `authenticate` at the root's next number,
  after its pickup, with the events it is passed then. So it does after a
  proof that ended as `next-factor` whose second challenge can no longer
  sign anyone in, or whose account has stopped asking for a second proof
  since: the new proof asks for what the account asks for then. A proof
  that asks for a second one writes no carried step and no
  `session-upgrade`, only `complete` with `outcome: next-factor`.
  Otherwise, as steps:
  `carried:<service>.<domain>` for each store the proof carries events for
  (core.principal, where the session principal's `remove-roles` is
  numbered), all of one store's events written together, as
  `challenge.answer` writes a challenge's. Then `group-move:<group root>`
  for each group in the proof's `groupTransfers`, a call to
  `group.change-principals` with `operation: move`, as `challenge.answer`
  makes it. `session-upgrade`, a call to
  `session.upgrade`. Last `complete`
  on the proof's root, not numbered so that a pickup cannot take its place
  and kept once by its step, with `source` (the hash of the `authenticate`
  event), `outcome` (`completed`, `next-factor`, `stale-merge`, `session-has-account` or
  `session-terminated`), and when completed the `session`, `account` and
  `principal`. All in core.challenge. No password, token or address is in
  any event, step, notice, log or error.
- Timing: the counts are written before any comparison. An account whose
  setup stopped partway is finished first, by a call to `account.register`
  that this command waits for. `authenticate` is written next. The command
  is then run for that stored event, see "A command that runs on an event":
  by the request, which waits for it, and by the event's notice from
  Pub/Sub. Whichever is second finds the work done. Only after `complete` is
  stored does the request call `session.access` and answer. A notice signs
  nothing.
- Idempotency: a session proves one password, on one root. The same
  username and password sent again writes no second proof: it holds a place
  and, found right, gives it back again, uses one pickup, finishes whatever work is left for the stored proof and
  is answered as the first time. After a stale merge, or a second
  challenge that ran out, it writes one more
  proof, see Events. After five pickups, right or wrong, the
  session cannot be signed in and a new session is needed. Each step is kept
  once by its store.
- Concurrency: of two right passwords from one session at once, one writes
  the proof; the other reads it and carries on from it, using no pickup,
  when it is of the same account, and is answered 400 `credentials`
  otherwise. Of several tries at once for a session that has its proof, one
  gets the next pickup number and is compared; the rest are answered 412
  with nothing compared. More than five passwords for one username from
  one caller at one moment are compared five at a time: right ones all sign
  in, and once five wrong ones are counted the rest are refused uncompared.
  Run under seeds in `tools/test/stress_invariants.test.mjs`. The request
  and the notice of one proof write the same steps.
  A merge whose numbered event is refused, because the session's principal
  changed after `session.save` worked it out, writes nothing but `complete`
  with `outcome: stale-merge`, and the session is left as it was, its place
  in every group too. The proof
  written after it is numbered straight after its own pickup, so it is
  written only if nothing else was since the stale one was read, and a
  request that reads the new proof before it is finished carries on from
  it: one new proof, whoever asks at that moment.
  A sign-in and another assignment of an account to the same session at
  once (an email's code answered, a registration): `session.upgrade` gives
  the session one account, and the other ends as `session-has-account`. Run
  each way at one moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: a refused try counts nowhere. A request that fails before its
  password is compared gives its place back, and if that fails too the
  place stays held for its 15 minutes. If a compared password's place
  cannot be counted or given back the request fails, nobody is told whether
  it was right, nothing is proved, and the place stays held, see Risks. If
  the pickup or the proof cannot be written, the
  caller is not told whether the password was right. If the account cannot
  be finished, no proof is written. If anything after the proof fails, the
  request fails with nothing answered; the notice is sent again until
  `complete` is stored, or until about 20 failed tries move it to the dead
  letters, and the same password sent again also carries on from where it
  stopped, at the cost of a pickup. If signing fails, everything is written
  and the same password gets the token. An upgrade refused for good is
  recorded after the carried events, which are not undone, see Risks.
- Tests: `services/core/domains/challenge/commands/password/test/unit/main.js`,
  `services/core/domains/challenge/commands/password/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: Pub/Sub delivering the notice to the deployed command, and a
  notice that ends in the dead letters. The generated steps against real
  stores and commands, which only a build runs. An unfinished account being
  finished at sign-in is run in the unit suite and in the tools test, not in
  a generated step: an event written before a step carries no context, and
  the setup needs its session's. The limit at the gateway, where the address
  is the one Google saw. That an unknown username takes as long as a wrong
  password is read from the code (one aggregate read and one comparison of
  the same cost either way) and not measured. The e2e scenario has not been
  run against a deployment.
- Risks: `services/core/RISKS.md` (Session, Challenge, Account)

### C.core.challenge.requests

- Procedure: `services/core/domains/challenge/commands/requests`
- Caller: internal only, no gateway route. Called by `challenge.password`,
  `challenge.issue-factor` and `challenge.answer`, with the caller's name
  passed on. Needs `session` in the context, or 403.
- Input: no payload. `options.operation`, one of `reserve`, `commit` and
  `release`. For `reserve`: `kind`, `password` or `factor`, `identity`, the
  account's root, and for `factor` a `requestId`. For the other two:
  `reservation`, the `root` and `requestId` a `reserve` answered. Anything
  else is 400.
- Preconditions: for `reserve`, fewer than 5 places counted on the count in
  the last 15 minutes, or 409 with `reason: requests`. For
  `kind: password`, also fewer than 5 counted and held together: while
  the count is full only because of held places it is read again every
  quarter of a second, 40 times, and then refused the same way. A held
  place takes room until the time it was held is 15 minutes past, whatever
  became of its request. For `commit`, the place is held or already
  counted, or 500.
- Result: `reserve` 200 with `reservation.root` and
  `reservation.requestId`. `commit` and `release` 204, only once the event
  is written.
- Events: on a count in core.challenge whose root is worked out from the
  kind, the account's root and the caller's name (SHA-256, shaped as a
  uuid). Requests with no caller named share one. `reserve` of
  `kind: password` writes `reserve-request` with a time and a new id, and
  in the same write, not numbered, `request` on the count of everyone's
  tries at the account, which refuses nobody and is never taken back.
  `reserve` of `kind: factor` writes `request` with a time and the id it
  was given. `commit` writes `commit-request` and `release`
  `release-request`, each with the id alone. Every write to a caller's
  count is numbered at the count's next number as just read. No username,
  password, address or caller's name is in any of them.
- Timing: waits for each write. A `reserve` that waits for a place holds
  its request, and the request of the command that called it, for up to
  about 10 seconds.
- Idempotency: `reserve` of `kind: factor` under an id that is counted
  writes nothing and answers the same place. `commit` of a counted place
  writes nothing. `release` of a place that is gone writes an event that
  changes nothing. Each `reserve` of `kind: password` is a new place.
- Concurrency: a write that loses its number is read and made again, so
  none is lost to another at the same moment and none is tied to a number
  worked out earlier. Held and counted places are checked together in the
  read the number comes from, so a sixth place is never held at once. Run
  at one moment in `tools/test/concurrent_runs.test.mjs` and under seeds in
  `tools/test/stress_invariants.test.mjs`.
- Failure: any failure of the store but a taken number is passed on, and
  the command that called decides what that means. A place whose request
  died while it was held stays held for its 15 minutes: it lets no
  password be compared, see Risks.
- Tests: `services/core/domains/challenge/commands/requests/test/unit/main.js`,
  `services/core/domains/challenge/commands/requests/blossm.yaml`
- Assumed: the generated steps against a real store, which only a build
  runs. Waiting for a place is in the unit suite and the tools tests, not
  in a generated step.
- Risks: `services/core/RISKS.md` (Challenge)

### C.core.challenge.issue-factor

- Procedure: `services/core/domains/challenge/commands/issue-factor`
- Caller: internal only, no gateway route. Called by `challenge.answer` and
  `challenge.password` once a first proof is stored that asks for a second
  one. Needs `session` in the context, or 403.
- Input: no payload. `options.proof`, the root of the first proof in
  core.challenge, from the command that calls it.
- Preconditions: the proof is there, was answered or authenticated, and
  holds `required`, or 400. The second challenge, if it is there already,
  can still sign someone in, or 409 with `reason: factor-spent` ("This
  sign-in ran out. Start it again."): it ended in a refusal, or was never
  answered and has expired or had five wrong answers. When it is not there:
  fewer than 5 second challenges made for this account by one caller
  in the last 15 minutes and still counted, or 409 with
  `reason: requests` ("Too many sign-ins have been started. Try again in a
  few minutes."). The account is the one the second proof belongs to. Calls with no
  caller named share one count for the account. Then those of
  `challenge.issue` for a mailed code.
- Result: 202. Body: `receipt.challenge` and `required.method`. Cookie
  `challenge`, a token for the second challenge signed by
  `challenge.issue` with the first proof's claims. The same for every call
  for one proof.
- Events: none on a count by this command. For a second challenge that is
  not there yet it asks `challenge.requests` to `reserve` a place of
  `kind: factor` for the account, under the challenge's own root as
  `requestId`, which writes a numbered `request` on the count for the
  account and the caller's name, before the address is read or anything is
  mailed. It has
  `challenge.issue` write the second challenge on a root worked out from the session's root, the proof's
  root, the number of the proof's event and the method (SHA-256, shaped
  as a uuid), with the proof's upgrade, events, `groupTransfers` and claims
  and with
  `method`. For `method: email` the account's address is decrypted with
  the `email/address` key and handed to `challenge.issue`, which counts
  and mails as for a sign-in. For `method: password` nothing is counted
  or mailed and there is no code. For `method: app` likewise, and the
  first proof's `factorAccount` is passed on as `options.account`. Where
  the challenge was counted is passed on as `options.flow`, the count's
  root and the id, and kept on the challenge as `factorFlow`, so that
  `challenge.answer` takes it back when the second proof is found right.
  Neither address is in any event, step, notice, log or error.
- Timing: calls `challenge.issue` and waits for it. See that row.
- Idempotency: by the root. A second call for one proof finds the
  challenge, writes and mails nothing, and is answered a new token for it.
  A call after one that was counted and then failed finds its count under
  the same id, counts nothing more and makes the challenge.
- Concurrency: two calls for one proof at one moment both find nothing.
  They are counted once, under the one id, and compete for the challenge's
  number: the one refused with 412 asks again until it is answered. Once
  the challenge is there nothing is written. Run at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: a failure reading the proof, the account or KMS is thrown before
  any challenge. A count written before a failure stays counted, and the
  same proof asked for again uses it. Whatever
  else `challenge.issue` refuses is passed on, the limit on codes for the
  address among it.
- Tests: `services/core/domains/challenge/commands/issue-factor/test/unit/main.js`,
  `services/core/domains/challenge/commands/issue-factor/blossm.yaml`
- Assumed: the generated steps against real stores and commands, which only
  a build runs. A mailed second challenge is not in a generated step: the
  account's address would have to be encrypted by the build, which is
  granted only the uses the command declares. It is in the unit suite and
  the tools test.
- Risks: `services/core/RISKS.md` (Challenge, Account)

### S.core.challenge

- Procedure: `services/core/domains/challenge/event_store`
- Caller: the challenge commands, inside the deployment. On no gateway.
- Input: actions `issue`, `answer`, `authenticate`, `complete`, `fail`,
  `pickup`, `request`, `reserve-request`, `commit-request`,
  `release-request`. A root is a
  challenge, or a request count named after the email's HMAC, or after the
  identity a caller of `challenge.issue` named, alone or with
  the caller's name, or the proof that a session's password was found
  right (worked out from the session's root, holding when, `method`, its
  number, the upgrade, the events and the `groupTransfers` it carries, never a
  username or password), or the
  second challenge of a sign-in (worked out from the session's root, the
  first proof's root, the number of its event and the method), or a count of
  passwords tried at a username, by one caller or by everyone (worked
  out from the account's root), or a count of second challenges made for an
  account by one caller (worked out from both).
- Result: `issue`, `answer`, `authenticate` and `complete` merge their payload, so a
  challenge's state keeps the encrypted `delivery`, when it has one, and after `answer` its
  `answered` time and `answerNumber`, and after `complete` its `source` (the
  hash of the `answer` or `authenticate` event), `outcome`, `session`,
  `principal` and `account`. An `authenticate` saved over an earlier proof
  drops that proof's `source`, `outcome`, `session`, `principal`, `account`,
  `required`, `factorAccount` and `events` first, so the state holds how the current proof ended or
  nothing. A challenge whose second proof is an app's code, and one answered with such a code,
  holds `factorAccount`, the reference of the account the code is checked
  against; one answered with such a code holds after `answer` the account
  event of its use (`factor`) and a bcrypt hash of the code (`proof`),
  never the code or the secret. `fail` adds one to `attempts`, and `pickup` one to
  `pickupAttempts`. `request` keeps the last 20
  request times, each with its id, and adds nothing for an id it holds.
  `reserve-request` keeps a time and an id apart in `reservations`, the
  last 20, and adds nothing for an id held or counted. `commit-request`
  moves the reservation with the id it names to the counted ones, at the
  time it was held, or does nothing when none has it. `release-request`
  removes the id it names from both, or nothing when neither has it. Each saved `issue` is published to the topic
  `issue.challenge.core`, which `comms.email.send-auth-code` is subscribed
  to, and each saved `answer` to `answer.challenge.core`, which
  `challenge.answer` is subscribed to, and each saved `authenticate` to
  `authenticate.challenge.core`, which `challenge.password` is subscribed
  to. Each reads the event back from this
  store. The store keeps one `complete` per `answer` or `authenticate` event
  for its command.
- Failure: a number already taken is 412.
- Tests: `services/core/domains/challenge/event_store/blossm.yaml`
- Assumed: growth. Counts and challenges are never removed. Publication to
  the three commands: no test in this repository publishes.
- Risks: `services/core/RISKS.md` (Challenge)

## Account

### C.core.account.register

- Procedure: `services/core/domains/account/commands/register`
- Route: `services/core/domains/account/command_gateway#register`
- Caller: a session, usually one with no account. `strict`,
  `privileges: none`. Needs `session` in the token, or 403.
- Input: exactly `username` and `password`, both strings, or 409 from the
  framework's validation. The username is lowercased, then must be 5 to 30
  characters of `a-z`, `0-9`, `-` and `_` starting with a letter or digit, or
  409 with `reason: username-invalid`. The password is taken as sent and must
  be at least 10 characters (Unicode code points) and at most 72 bytes, or
  400 with `reason: password_length`. Nothing else is asked of a password,
  and it is not checked against known breaches. The gateway adds the
  caller's name.
- Preconditions: in this order. The username is not `admin`,
  `administrator`, `api`, `auth`, `authenticator`, `blossm`, `root`,
  `security`, `support`, `system` or `www`, and no account has it, or 409
  with `reason: username-unavailable`. No answer repeats the username. The
  session has registered no other username, whatever its token says, and
  the principal its token names is not already some account's, or 409 with
  `reason: session-has-account`. A session given an account by a sign-in
  is refused here only when its token says so. One sent with a token from
  before that sign-in claims the username and its account is finished, but
  the session keeps the account it has: `session.upgrade` refuses the other,
  and the request is answered 403 by `session.access`, see Risks. Fewer than 5 registrations counted for the
  caller in the last 15 minutes, or 409 with `reason: requests`,
  as `challenge.issue` answers its limit. Requests with no caller named
  share one count.
  Only a request that gets this far is counted: asking again for one's own
  account, and a username that is taken or malformed, are not.
- Result: 202. Body: `receipt.account`, `receipt.principal`, the new
  `context`, and cookie `access` from `session.access`, expiring exactly when
  the caller's token does. The session the account was registered from gets
  the same receipt and a newly signed cookie by asking again with the same
  username, whatever password it sends. Any other session signs in to the
  account with `session.save` and the username and password. Called by
  `challenge.password` with `options.finish` for an account whose setup
  stopped partway, it finishes the work left for the stored event and
  answers 204, signing nothing. A forgotten password is replaced with
  `account.recover-password` when the account was given an email with
  `account.add-email`. With no email on the account, the
  account is lost with it.
- Events: first `request` on a count's root, worked out from the caller's
  address, numbered, in core.account, with a time and an id and nothing
  else. Then, in one write that the store commits whole or not at all,
  `register-username` on the account root, numbered 0, and `claim-session`
  on a root worked out from the session's hash, numbered 0, naming the
  account. `register-username` holds the lowercase username, the bcrypt hash
  of the password, the account's own reference, its principal (the
  session's, or a new one) and a SHA-256 hash of the session it came from.
  The hash keeps the session's reference out of the account's state, the
  completion and the notices. The event itself still carries the request's
  context, session reference included, as every event does. Then, as steps:
  `principal-setup`, principal `add-roles` (AccountAdmin over the account)
  and `set-subject` (the account) in core.principal, written together.
  `session-upgrade`, a call to `session.upgrade` with the account and the
  principal. Last `complete` on the account root, numbered 1, with `source`
  (the hash of the `register-username` event), `outcome: registered`,
  `account` and `principal`. The password is in no event, step, notice, log
  or error.
- Timing: `register-username` is written first. The command is then run for
  that stored event, see "A command that runs on an event": by the request,
  which waits for it, and by the event's notice from Pub/Sub. Whichever is
  second finds the work done. Only after `complete` is stored does the
  request call `session.access` and answer. A notice signs nothing.
- Idempotency: the account root is worked out from the lowercased username
  (SHA-256 of `account.identity`, `username` and the name, shaped as a
  uuid), so a second registration lands on the same root. The session that
  registered asks again and writes no second account: the command finishes
  whatever work is left for the stored event and answers as the first time.
  Each step is kept once by its store.
- Concurrency: of two registrations of one username at once, one writes the
  account. The other reads it again and is answered as it would be had it
  asked later: with that account when it comes from the same session, and
  409 `username-unavailable` otherwise. Of two usernames asked for by one
  session at once, one is written; the other loses the number of the
  session's claim, so nothing of it is stored and its username stays free,
  and it is answered 409 `session-has-account`. A count that loses its
  number to another from the same address is read and tried again until it
  is written or the limit is reached. A registration and a sign-in
  of one session that cross: `session.upgrade` gives the session one of the
  two accounts. When it is the other one, the username is claimed and its
  account finished all the same, and the request is answered 403 by
  `session.access`, also when it asks again, see Risks. The request and the notice of one account write the same
  steps and the same completion. Nothing else can write to the account
  between its two events: `set-password` refuses an account whose setup has
  not finished. Run each way at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: if `register-username` is not written, nothing is. If anything
  after it fails, the request fails with nothing answered and the username
  stays taken; the notice is sent again until `complete` is stored, or until
  about 20 failed tries move it to the dead letters, and the same session
  asking again also carries on from where it stopped. A session that ended
  before it was given the account is left as it is and the account is
  finished all the same, and so is a session that was given another account:
  `session.upgrade` refuses each with a `reason`, `session-terminated` or
  `session-has-account`, and any other failure is tried again. An
  ended session is refused at the gateway, and by `session.access` with 400.
  If signing fails, everything is written and asking again gets the token. A
  request refused after it was counted stays counted.
- Tests: `services/core/domains/account/commands/register/test/unit/main.js`,
  `services/core/domains/account/commands/register/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: Pub/Sub delivering the notice to the deployed command, and a
  notice that ends in the dead letters. Two events on two roots being one
  transaction is read from the released store's code and run against a
  model of the database, not against PostgreSQL. The limit at the gateway,
  where the address is the one Google saw. The e2e scenario has not been run
  against a deployment.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.set-password

- Procedure: `services/core/domains/account/commands/set-password`
- Route: `services/core/domains/account/command_gateway#set-password`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: `currentPassword` (string, compared against the stored hash, at most
  72 bytes, or 400 with `reason: password`, limited to 5 tries in 15 minutes
  per account or 409 with `reason: requests`), and `password` (string, at least
  10 characters and at most 72 bytes, or 400 with `reason: password_length`),
  as `account.register` asks.
- Preconditions: the account has a username, or 400 with
  `reason: no-username`: an account that signs in with an email has no
  password. Its setup has finished, or 409 with `reason: registering`. The
  current password must match before replacement.
- Result: 202. Body: `receipt.account`. The new password signs in from then
  on and the old one does not. No session is ended.
- Events: `set-password` on the account root, numbered as its next event,
  with the bcrypt hash and nothing else, in core.account.
- Timing: written before the answer.
- Idempotency: none. Each call replaces the password again, with a hash that
  differs each time.
- Concurrency: of two at once, one is answered 412.
- Failure: a store failure is thrown and the password stays as it was.
- Tests: `services/core/domains/account/commands/set-password/test/unit/main.js`,
  `services/core/domains/account/commands/set-password/blossm.yaml`,
  `tools/e2e/scenarios/2_member.mjs`, `tools/e2e/scenarios/10_username.mjs`
- Assumed: two at once. The e2e scenarios have not been run against a
  deployment since this changed.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.add-email

- Procedure: `services/core/domains/account/commands/add-email`
- Route: `services/core/domains/account/command_gateway#add-email`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: `email` (an email, lowercased).
- Preconditions: in this order. The account has a username, or 400 with
  `reason: no-username`: an account registered with an email is that
  email's already. Its setup has finished, or 409 with
  `reason: registering`. It has no other email, or 409 with
  `reason: account-has-email`: an account keeps the address it has, and one
  that has an address is told nothing about another. Fewer than 5 requests
  that got this far by this account in 15 minutes, and fewer than 5 by
  this caller, requests with no caller named sharing one count, or 409 with `reason: requests`,
  the same whether or not the address is anyone's. No other account has
  the address, by registration or by a claim, or 409 with
  `reason: email-unavailable` and "This email isn't available.", never with
  the address. Then those of `challenge.issue`.
- Result: 204 with nothing mailed when the address is the account's
  already. Otherwise the status of `challenge.issue`, 202. Body:
  `receipt.challenge` and nothing else. Cookie `challenge`. Nothing about the
  account or the address is written until the code is answered, and until
  then the address is nobody's: asking again issues another challenge.
  Answering the code is answered 202 by `challenge.answer`, with the
  `challenge` cookie cleared and no token, since the session has the
  account already.
- Events: `request` on the count for the caller's name and on the count
  for the account, each on a root worked out from what it counts, numbered,
  written together in core.account with a time and an id and nothing else,
  before the address is refused or mailed. None for the 204, nor for the
  refusals before it. It works out the two events the challenge
  carries, for one step in core.account: `claim-email` on a root worked out
  from the address's HMAC (SHA-256 of `account.identity`, `email` and the
  HMAC, shaped as a uuid), numbered 0, with the HMAC and the account's
  reference, and `set-email` on the account's root, numbered as its next
  event from when it was read, with the address encrypted with the
  `email/address` key and the claim's reference. The address is in neither
  as it was sent.
- Timing: calls `challenge.issue` and waits for it. See that row.
- Idempotency: none before the code is answered: each call counts, issues another
  challenge and counts against the email's limits. After it, 204.
- Concurrency: a count that loses its number to another request at the
  same moment is read and checked again, until it is written or a limit is
  seen: each lost number is one more counted, so the limit ends the tries.
  Two accounts that are each mailed a code for one address
  and answer both: the claim's number is taken once, the other answer's
  step is refused whole, so neither of its events is written, and it ends
  as `identity-taken`. Two addresses answered for one account: the
  account's number is taken once, the other answer's step is refused
  whole, its address stays free, and it ends as `stale-account`. So does an
  answer that comes after the account's password was replaced. See
  `challenge.answer`. Each is run at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: a failure reading the secret, the account or KMS is thrown before
  any challenge. A request refused by a limit counts nowhere. A failure
  after the counts are written leaves them counted. Whatever `challenge.issue` refuses is passed on.
- Tests: `services/core/domains/account/commands/add-email/test/unit/main.js`,
  `services/core/domains/account/commands/add-email/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and commands, which only
  a build runs. An answered code is in `challenge.answer`'s generated steps
  and the tools test, not in a generated step here: a step cannot know the
  code. That an address with an account and one without take the same time
  to refuse or accept. The e2e scenario has not been run against a
  deployment.
- Risks: `services/core/RISKS.md` (Account, Challenge)

### C.core.account.recover-password

- Procedure: `services/core/domains/account/commands/recover-password`
- Route: `services/core/domains/account/command_gateway#recover-password`
- Caller: a session, usually one with no account. `strict`,
  `privileges: none`. Needs `session` in the token, or 403.
- Input: exactly `username` and `newPassword`, both strings, or 409 from the
  framework's validation. The username is lowercased and nothing else is
  asked of it: one that could never be an account's is answered as one
  nobody has. The new password is taken as sent and must be at least 10
  characters (Unicode code points) and at most 72 bytes, or 400 with
  `reason: password_length`, asked before anything is read so that it says
  nothing about the username. The gateway adds the caller's name.
- Preconditions: those of `challenge.issue`, counted against the username:
  fewer than 5 requests for this username by this caller in 15
  minutes, and fewer than 20 for the username from anyone, or 409 with
  `reason: requests`. The count is on a root worked out from the username,
  so it is the same count, and the same refusal, whether or not the
  username has an account or the account an email.
- Result: 202, always. Body: `message` ("If this account has a recovery
  email, a code was sent.") and `receipt.challenge`. Cookie `challenge`.
  The same status and body for a username with an account and an email, one
  with an account and no email, and one nobody has. Only for the first is
  a code mailed, to the email the account has. For the other two the
  challenge is stored, mailed to nobody and carries nothing: every code
  sent for it is answered as a wrong one, as for any challenge. Nothing is
  replaced until the code is answered. The answer, by `challenge.answer`,
  writes the new password's hash, and for a session with no principal also
  gives the session the account: 202 with `context` and cookie `access`. A
  session that has a principal is answered 202 with no token and signs in
  with the username and the new password, see Risks. An account with no
  email cannot be recovered. For an account whose second proof is an
  authenticator app the challenge is also passed `required.method: app`
  and the account's reference: the mailed code alone replaces nothing, and
  the password is replaced once a code of the app or a recovery code
  answers the second challenge. An account whose second proof is a mailed
  code is asked for nothing more: the mailed code is that proof.
- Events: none of its own. For an account with an email it works out the
  event the challenge carries, for one step in core.account: `set-password`
  on the account's root, numbered as its next event from when it was read,
  with the bcrypt hash of the new password and nothing else. And the
  upgrade, the account and its principal, when the session has no
  principal. The password is in no event, step, notice, log or error as it
  was sent, and neither is the address.
- Timing: the hash is made for every request. The account's address is
  decrypted with the `email/address` key and handed to `challenge.issue`,
  which this command waits for. See that row.
- Idempotency: none. Each call counts and issues another challenge.
- Concurrency: two recoveries of one account that are both answered, or one
  answered after the password was replaced or an email added: the
  account's number is taken once, and the later answer's step is refused
  and ends as `stale-account`, with nothing written and the session given
  nothing. See `challenge.answer`. Run at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: a failure reading the account or KMS is thrown before any
  challenge. Whatever `challenge.issue` refuses is passed on.
- Tests: `services/core/domains/account/commands/recover-password/test/unit/main.js`,
  `services/core/domains/account/commands/recover-password/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and commands, which only
  a build runs. An account with an email is not in a generated step: its
  address would have to be encrypted by the build, which is granted only
  the uses the command declares, and the command has no use for
  encrypting. It is in the unit suite and the tools test. That the three
  kinds of username take the same time: they do not do the same work, see
  Risks. The limit at the gateway, where the address is the one Google
  saw. The e2e scenario has not been run against a deployment.
- Risks: `services/core/RISKS.md` (Account, Challenge)

### C.core.account.enable-email-factor

- Procedure: `services/core/domains/account/commands/enable-email-factor`
- Route: `services/core/domains/account/command_gateway#enable-email-factor`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: none.
- Preconditions: in this order. The account has a username, or 400 with
  `reason: no-username`. It has an email, given by `account.add-email`,
  or 409 with `reason: no-email`. It does not ask for a second proof
  already, or 409 with `reason: two-factor-enabled`. Then those of
  `challenge.issue`, counted against the account's address.
- Result: the status of `challenge.issue`, 202. Body: `receipt.challenge`
  and nothing else. Cookie `challenge`. Nothing is turned on until the
  code mailed to the account's address is answered: `challenge.answer`
  then answers 202 with the `challenge` cookie cleared and no token. From
  then on a sign-in with the username and password also needs a code
  mailed to the address, and a sign-in with a mailed code also needs the
  password.
- Events: none of its own. It works out the event the challenge carries:
  `enable-two-factor` on the account's root, numbered as its next event
  from when it was read, with `twoFactor` (`method: email`,
  `enabled: true`). The address is decrypted with the `email/address` key
  and handed to `challenge.issue`; it is in no event, step, notice, log or
  error as plain text.
- Timing: calls `challenge.issue` with `purpose: email-factor` and waits
  for it. See that row.
- Idempotency: none before the code is answered: each call issues another
  challenge and counts against the address's limits. After it, 409.
- Concurrency: two codes answered for one account, or one answered after
  the account changed: the account's number is taken once and the later
  answer ends as `stale-account`. See `challenge.answer`. Run at one
  moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: a failure reading the account or KMS is thrown before any
  challenge. Whatever `challenge.issue` refuses is passed on.
- Tests: `services/core/domains/account/commands/enable-email-factor/test/unit/main.js`,
  `services/core/domains/account/commands/enable-email-factor/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and commands, which only
  a build runs. A mailed code is not in a generated step, as for
  `account.recover-password`. The e2e scenario has not been run against a
  deployment.
- Risks: `services/core/RISKS.md` (Account, Challenge)

### C.core.account.disable-two-factor

- Procedure: `services/core/domains/account/commands/disable-two-factor`
- Route: `services/core/domains/account/command_gateway#disable-two-factor`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: `password` (string) or `code` (string), each optional to the
  framework's validation.
- Preconditions: for an account whose second proof is an authenticator
  app: `code` is a string, or 409 with `reason: wrong` and nothing
  counted; then those of `account.verify-authenticator` with the try
  counted, so a code of the app or a recovery code, never the password
  alone. For an account whose second proof is a mailed code, in this
  order. Fewer than 5 passwords tried here for this account in 15 minutes,
  or 409 with `reason: requests` and nothing compared. The password
  matches the account's hash and is no longer than 72 bytes, or 400 with
  `reason: password`. No mail is asked for, so that someone who lost the
  mailbox and is still signed in can turn it off.
- Result: 204 with nothing compared or counted when the account asks for
  no second proof. Otherwise 202 with `receipt.account`. The next sign-in
  needs one proof.
- Events: `request` on the count for the account, on a root worked out
  from the account's, numbered, with a time and an id and nothing else,
  before the password is compared. Then `disable-two-factor` on the
  account's root, numbered as its next event from when it was read, with
  `twoFactor.enabled: false`. All in core.account. The password is in no
  event, step, notice, log or error. For an app the count is written by
  `account.verify-authenticator`, on its own root, and the code's use is
  not written apart: the event that turns the proof off takes the number
  it would have had, and the store drops the account's secret, step and
  digests from its state with it. The code is in no event, step, notice,
  log or error.
- Timing: the count is written before the comparison. The event is written
  by the framework before the answer.
- Idempotency: the same sent again finds it off: 204.
- Concurrency: a count that loses its number is read and checked again
  until it is written or the limit is seen. Of two right requests at one
  moment one writes the event and the other is answered 412; sent again,
  it is 204. Run at one moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: a refused try counts nowhere, and a try refused after it was
  counted stays counted. If the count cannot be written nothing is
  compared.
- Tests: `services/core/domains/account/commands/disable-two-factor/test/unit/main.js`,
  `services/core/domains/account/commands/disable-two-factor/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores, which only a build
  runs. The e2e scenario has not been run against a deployment.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.verify-authenticator

- Procedure: `services/core/domains/account/commands/verify-authenticator`
- Caller: internal only, no gateway route. Called by `challenge.answer`,
  `account.confirm-authenticator`, `account.regenerate-recovery-codes` and
  `account.disable-two-factor`. The one place a code of an authenticator
  app is computed and a recovery code hashed, and the one identity that
  can decrypt with the `authenticator/secret` key.
- Input: `code` (string). `options.account`, the root of the account, or
  400. `options.purpose`: none, `confirm` or `regenerate`.
  `options.counted`: whether the try is counted. Options come only from
  the calling command.
- Preconditions: every refusal is 409 with `reason: wrong` ("This code is
  wrong."), whatever was wrong, but for the count. When counted: fewer
  than 5 tries for this account in 15 minutes, or 409 with
  `reason: requests`, before anything is compared. With no purpose or
  `regenerate`, the account's second proof is an app that is on; with
  `confirm`, the account has a secret waiting. Spaces and dashes are taken
  out of the code and capitals lowered. Six digits are a code of the app
  (RFC 6238: HMAC-SHA-1, 30 second steps, six digits): right when it is
  the code of the current step, the one before or the one after, and that
  step is later than the last one the account accepted (`totpStep`). So a
  code is taken from 30 seconds before its step begins until 30 seconds
  after it ends, once. 32 hexadecimal characters are a recovery code:
  right when its salted SHA-256 digest is one the account keeps, compared
  in constant time, and only with no purpose. Anything else is wrong
  before the secret is read.
- Result: 200 with `number` (the account's next event number, from when
  it was read), `proof` (the account event that records the use, for the
  caller to write at that number) and, for `confirm` and `regenerate`,
  `recoveryCodes`: ten new codes, 16 random bytes each as 32 hexadecimal
  characters, plain, here only. The proof is `record-totp-step` with the
  step; `use-recovery-code` with what the account keeps of the code, which
  its store then takes off the list; each with the account's
  `authenticatorId`, so that the use is of the app it was checked against;
  `enable-authenticator` with `twoFactor` (`method: app`,
  `enabled: true`), the waiting ciphertext as `authenticatorSecret`, the
  step and the ten digests; or `regenerate-recovery-codes` with the step
  and the ten digests.
- Events: `request` on the count, numbered, when counted. No account
  event: the caller writes the proof, and its number is what makes a code
  good once. The secret is decrypted in memory to compute three codes and
  is in nothing written, answered or logged. No code is in any event,
  step, notice, log or error.
- Timing: the count is written before anything is compared.
- Idempotency: none of its own. Asked again before the caller wrote the
  proof it answers the same number, and for `confirm` and `regenerate`
  other recovery codes.
- Concurrency: two checks of one code at one moment both answer the same
  number: only one caller's event is written there, see each caller. A
  count that loses its number is read and checked again until it is
  written or the limit is seen.
- Failure: a failure reading the account or KMS is passed on as it is. If
  the count cannot be written nothing is compared.
- Tests: `services/core/domains/account/commands/verify-authenticator/test/unit/main.js`,
  `services/core/domains/account/commands/verify-authenticator/blossm.yaml`
- Assumed: the generated steps against real stores, which only a build
  runs. A code of the app is in no generated step: the build would have to
  encrypt a secret, and is granted only the use the command declares,
  `decrypt`. It is in the unit suite, computed apart from the command, and
  in the tools test. The key's grants have not been checked against a
  deployment.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.begin-authenticator

- Procedure: `services/core/domains/account/commands/begin-authenticator`
- Route: `services/core/domains/account/command_gateway#begin-authenticator`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: optional `password` (string). Required when the account has a
  password, compared against the stored hash (at most 72 bytes, or 400 with
  `reason: password`, limited to 5 tries in 15 minutes per account or 409 with
  `reason: requests`). Ignored for an email-only account with no password.
- Preconditions: in this order. A username account's setup has finished,
  or 409 with `reason: registering`. The account does not ask for a second
  proof already, of either kind, or 409 with `reason: two-factor-enabled`.
  When the account has a password, the current password must match. An account
  with no email, and one registered with an email, may both set up an app.
- Result: 202. Body: `secret`, 20 random bytes in base32, and `uri`, an
  `otpauth://totp/` link an app reads, labelled with the network and the
  username (the network alone for an account with none, never an email),
  with `algorithm=SHA1`, `digits=6` and `period=30`. Answered here once and
  never again. Nothing is on yet.
- Events: `begin-authenticator` on the account's root, numbered as its
  next event from when it was read, with `authenticatorPending`, the
  secret encrypted with the `authenticator/secret` key, and
  `authenticatorId`, 16 random bytes that this setting up is known by. The secret is in
  no event, step, notice, log or error as plain text.
- Timing: the event is written by the framework before the answer.
- Idempotency: none. Each call makes another secret, which replaces the
  one waiting: a lost answer is another call, and the secret answered last
  is the one a code confirms.
- Concurrency: of two at one moment one writes its event and the other is
  answered 412.
- Failure: a failure reading the account or KMS is thrown before anything
  is written.
- Tests: `services/core/domains/account/commands/begin-authenticator/test/unit/main.js`,
  `services/core/domains/account/commands/begin-authenticator/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and KMS, which only a
  build runs. The e2e scenario has not been run against a deployment.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.confirm-authenticator

- Procedure: `services/core/domains/account/commands/confirm-authenticator`
- Route: `services/core/domains/account/command_gateway#confirm-authenticator`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: `code` (string).
- Preconditions: in this order. The account does not ask for a second
  proof already, or 409 with `reason: two-factor-enabled`. It has a secret
  waiting, or 409 with `reason: no-authenticator`. Then those of
  `account.verify-authenticator` with `purpose: confirm` and `counted: true`
  (limited to 5 tries in 15 minutes per account in its own bucket, or 409 with
  `reason: requests`): a code of the app made from the waiting secret, or 409
  with `reason: wrong`. A recovery code confirms nothing.
- Result: 202. Body: `recoveryCodes`, ten codes, plain, here once and
  never again, and `receipt.account`. From then on a sign-in with the
  username and password, or with a mailed code, also needs a code of the
  app or a recovery code, and so does replacing a forgotten password.
- Events: `enable-authenticator` on the account's root, at the number the
  check answered, as that row gives it. No code and no recovery code is
  in any event, step, notice, log or error.
- Timing: calls `account.verify-authenticator` and waits for it. The
  event is written by the framework before the answer.
- Idempotency: sent again it is 409 with `reason: two-factor-enabled`. A
  lost answer loses the recovery codes: `account.regenerate-recovery-codes`
  makes others.
- Concurrency: of two at one moment one writes its event and the other is
  answered 412.
- Failure: whatever the check refuses is passed on, with nothing written.
- Tests: `services/core/domains/account/commands/confirm-authenticator/test/unit/main.js`,
  `services/core/domains/account/commands/confirm-authenticator/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and commands, which
  only a build runs; none confirms, as for
  `account.verify-authenticator`. The e2e scenario has not been run
  against a deployment.
- Risks: `services/core/RISKS.md` (Account)

### C.core.account.regenerate-recovery-codes

- Procedure: `services/core/domains/account/commands/regenerate-recovery-codes`
- Route: `services/core/domains/account/command_gateway#regenerate-recovery-codes`
- Caller: a session signed in to an account. `strict`, `privileges: none`,
  needs `account` in the token. The account is the token's.
- Input: `code` (string).
- Preconditions: the account's second proof is an app that is on, or 409
  with `reason: no-authenticator`. Then those of
  `account.verify-authenticator` with `purpose: regenerate` and the try
  counted: a code of the app, never a recovery code.
- Result: 202. Body: `recoveryCodes`, ten new codes, plain, here once,
  and `receipt.account`. Every earlier recovery code stops working.
- Events: `request` on the count, by the check. Then
  `regenerate-recovery-codes` on the account's root, at the number the
  check answered, with the step and the ten digests. No code is in any
  event, step, notice, log or error.
- Timing: calls `account.verify-authenticator` and waits for it. The
  event is written by the framework before the answer.
- Idempotency: none. The same code sent again is refused as used, and a
  later code makes other codes.
- Concurrency: of two at one moment one writes its event and the other is
  answered 412.
- Failure: whatever the check refuses is passed on, with nothing written
  but the count.
- Tests: `services/core/domains/account/commands/regenerate-recovery-codes/test/unit/main.js`,
  `services/core/domains/account/commands/regenerate-recovery-codes/blossm.yaml`,
  `tools/e2e/scenarios/10_username.mjs`
- Assumed: the generated steps against real stores and commands, which
  only a build runs; none regenerates, as for
  `account.verify-authenticator`. The e2e scenario has not been run
  against a deployment.
- Risks: `services/core/RISKS.md` (Account)

### S.core.account

- Procedure: `services/core/domains/account/event_store`
- Caller: `session.save`, `challenge.answer`, `challenge.password`,
  `challenge.issue-factor`, `account.enable-email-factor`
  `account.verify-authenticator` and `account.recover-password` (which
  only read accounts), `account.begin-authenticator`,
  `account.confirm-authenticator`, `account.regenerate-recovery-codes`,
  `account.disable-two-factor`, `account.add-email` (which writes only counts), `account.register` and `account.set-password`, inside the
  deployment. On no
  gateway.
- Input: actions `register`, `set-password`, `register-username`,
  `complete`, `claim-session`, `claim-email`, `set-email`,
  `enable-two-factor`, `disable-two-factor`, `begin-authenticator`,
  `enable-authenticator`, `record-totp-step`, `use-recovery-code`,
  `regenerate-recovery-codes` and `request`. An account that
  asks for a second proof holds `twoFactor` (`method: email` or `app`,
  `enabled: true`), and one that turned it off `enabled: false`. An
  account setting up an authenticator app holds `authenticatorId`, random
  and new with each secret, kept until the app is turned off, and
  `authenticatorPending`,
  the secret encrypted with the `authenticator/secret` key; once a code
  confirmed it, `authenticatorSecret` (the same ciphertext), `totpStep`
  (the last 30 second step a code was accepted for) and `recoveryCodes`
  (a salt and a SHA-256 digest for each code not yet used), and no longer
  `authenticatorPending`: a secret is confirmed once. A sign-in that used
  a code leaves `factorChallenge`, the root of its challenge. No secret and
  no recovery code is kept plain. A count of codes tried at
  `account.disable-two-factor` and `account.regenerate-recovery-codes` is
  on a root worked out from the account's. A count
  of passwords tried at `account.disable-two-factor` is on a root worked
  out from the account's. A root is an account, an
  email's claim (worked out from the email's HMAC, holding the HMAC and the
  reference of the username account the email was added to), a
  session's claim on the one username it registered (worked out from the
  session's hash, holding the account's reference), or a count of
  registrations by one caller, or of addresses asked about with
  `account.add-email` by one caller or by one account (each worked out
  from what it counts, holding the
  times of its last five). An account registered with an email is on the
  root worked out from that email's HMAC, as a claim would be, so an email
  has one or the other. An account an email was added to holds the address
  encrypted and the claim's reference, `emailClaim`. An email is kept as an HMAC and encrypted, never
  plain. A
  username is kept lowercase and readable, in a store whose blocks are
  encrypted, with the password's bcrypt hash, the account's own reference,
  its principal and a hash of the session it was registered from; `complete`
  adds the hash of that event and how the setup ended. Indexed by `emailHmac`
  and the principal, not by username: a username's root is worked out from
  it. An email's account is found by that index, and written on the root
  worked out from the HMAC.
- Result: each action's payload is merged over the state, except
  `request`, which adds its time to a list of five;
  `use-recovery-code`, which takes the code it names (`recoveryCode`) off
  `recoveryCodes`; `enable-authenticator`, which also drops
  `authenticatorPending`; and `disable-two-factor`, which also drops
  `authenticatorId`, `authenticatorSecret`, `totpStep` and
  `recoveryCodes`.
- Failure: a number already taken is 412, which is what keeps a username to
  one account, a session to one username registration and an email to one
  account: `register` and `claim-email` are both numbered 0 on the email's
  root.
- Tests: `services/core/domains/account/event_store/blossm.yaml`
- Assumed: against a real store, two registrations of one email at once
  (the tools test runs them over a model). Growth: counts and claims are never
  removed, and every counted registration stays as an event.
- Risks: `services/core/RISKS.md` (Account)

## Group

### C.core.group.add-principals

- Procedure: `services/core/domains/group/commands/add_principals`
- Route: `services/core/domains/group/command_gateway#add-principals`
- Caller: a session with a principal. `strict`, `privileges: none`, needs
  `principal` in the token. For a group that exists (a root is sent) the
  caller must be on the group's list of admins and have come through a network
  the group lets in, or 403. With no root anyone with a principal makes a new
  group. `group.change-principals` decides both.
- Input: `principals`, each with `root`, `service`, `network` and `roles`
  (GroupAdmin, GroupMember). At most 100 a request, or 400. An empty root,
  service or role list is 400. An entry repeated with the same root, service
  and network is added once, with all its roles. Entries that share a root and
  differ in service or network stay apart, though a principal is its root
  alone everywhere else: both name one record, and the request is then
  answered 412.
- Preconditions: none of its own. Nobody is told to wait for a change before
  theirs.
- Result: what `group.change-principals` answers for `add`, passed on: 202
  once each principal named holds what it is to hold, or 204 when nothing
  changes. For a new group the body holds `receipt.group`, and the caller is
  its first admin.
- Events: none of its own. It calls `group.change-principals` with
  `operation: add` and the principals as sent.
- Timing: answers after that call, which answers once the roles are written.
- Idempotency: a repeat finds what it asks for held and answers 204. A repeat
  while the roles of the first are not yet written sends them again and
  answers 202. A repeat that makes a new group makes another: the root is new
  each time.
- Concurrency: of two changes to one group at once, one is answered 412 and
  writes nothing. An addition that promotes no one competes too.
- Failure: whatever `group.change-principals` fails with is passed on.
- Tests: `services/core/domains/group/commands/add_principals/test/unit/main.js`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/6_admins.mjs`,
  `tools/e2e/scenarios/8_networks.mjs`
- Assumed: one root named with two services or networks. A caller on a second
  network. The generated steps against the real owner, which only a build
  runs.
- Risks: `services/core/RISKS.md` (Group, Principal, Retries)

### C.core.group.remove-principals

- Procedure: `services/core/domains/group/commands/remove_principals`
- Route: `services/core/domains/group/command_gateway#remove-principals`
- Caller: a session with a principal. `strict`, `privileges: none`, needs
  `principal` in the token and a root. The caller must have come through a
  network the group lets in and be in the group, or 403. A member may remove
  only themselves. An admin may remove anyone but themselves.
  `group.change-principals` decides all of it.
- Input: `principals`, each with `root`, `service`, `network` and optionally
  `roles` (GroupAdmin). With no roles the principal leaves the group. With
  GroupAdmin they become a member again. No limit on how many are named.
- Preconditions: none of its own. Nobody is told to wait for a change before
  theirs.
- Result: what `group.change-principals` answers for `remove`, passed on: 202
  once each principal named holds what it is to hold, or 204 when nothing
  changes.
- Events: none of its own. It calls `group.change-principals` with
  `operation: remove` and the principals as sent.
- Timing: answers after that call, which answers once the roles are taken.
  A scene token of someone put out works until its gateway reads the roles
  again.
- Idempotency: a repeat finds nothing to change and answers 204. A repeat
  while the first has not reached the principal sends it there again and
  answers 202.
- Concurrency: of two changes to one group at once, one is answered 412 and
  writes nothing.
- Failure: whatever `group.change-principals` fails with is passed on.
- Tests: `services/core/domains/group/commands/remove_principals/test/unit/main.js`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/6_admins.mjs`
- Assumed: a request that names very many principals. The generated steps
  against the real owner, which only a build runs.
- Risks: `services/core/RISKS.md` (Group, Principal)

### C.core.group.change-principals

- Procedure: `services/core/domains/group/commands/change_principals`
- Caller: internal only, no gateway route. Called by `group.add-principals`,
  `group.remove-principals`, `scene.register`, `key.create`, `key.revoke`,
  `challenge.answer` and `challenge.password`. For `add` and `remove` on a
  group that exists it asks what those rows say of the caller in the context,
  read from the group's list of admins and, for a member who leaves, from the
  group's record of them, or 403. `set` and `move` ask nobody: the commands
  that send them have decided already.
- Input: no payload. The group's `root`, and `options.operation`, one of
  `add`, `remove`, `set` and `move`, or 400. For the first three
  `principals`, each with `root`, `service`, `network` and `roles`. For
  `move`, `from` and `to`, a principal each. For a `set` that makes a group,
  `network`.
- Preconditions: the group exists, or 404. An `add` with no root makes a
  group with the caller as admin and the caller's network let in. A `set`
  that names a `network` makes the group on its root when there is none.
- Result: 202 once something was written and is written to each principal,
  or once a record that had not reached its principal has. With
  `receipt.group` when a group was made. 204 when every record, its
  principal and what was asked agree already.
- Events: all in core.group and in one write. For each principal whose
  record is to say something else, `set-principal-roles` on a root worked
  out from the group and the principal (SHA-256 of `group.principal`, the
  group's network, service and root and the principal's root, shaped as a
  uuid), numbered at that root's next number, with the group, the principal,
  the roles it is to hold, all of them and lowest first, and `revision`,
  which is that number. With them `set-admins` on the group with its whole
  list of admins, numbered at the group's next number, written when the list
  is the same too. For a new group also `add-networks`. `add` gives the
  roles named beside what the record holds, and GroupMember always. `remove`
  takes GroupAdmin when it is named and everything when no role is. `set`
  gives exactly what is named. `move` gives `to` what both hold, `from`
  nothing, and `from`'s place on the list to `to`.
- Timing: the write is confirmed first. Then `group.apply-principal` is
  called for each record written, and for each that agrees with what was
  asked and was never finished, and the answer waits for all of them.
- Idempotency: a repeat finds the records as asked. It answers 204 when each
  is finished and its principal holds what it says. When one is not
  finished it is sent to its principal again and the answer is 202. When one
  is finished and its principal holds something else it is written again at
  a new revision.
- Concurrency: every change takes the group's next number, so of two changes
  to one group read from the same state one is written and the other is
  answered 412 with nothing written, roles included. A change sent by
  someone put out between its read and its write loses its number the same
  way. A `set` or a `move` that loses its number is not refused: it reads
  again and finds what it asked for done, or does it. They are steps of
  work that a request and a notice run at one moment, asking for the same
  thing, and they ask nobody. Changes to one principal each write a later revision, and the
  principal's store keeps the highest it is sent: roles that arrive late,
  twice or out of order end at the last record. Run under seeds, with the
  roles delivered in every order, in `tools/test/stress_invariants.test.mjs`.
- Failure: a taken number is 412. When the write is stored and a record does
  not reach its principal, the failure is passed on with the record kept:
  the record's notice sends it again, and so does the same change sent again.
- Tests: `services/core/domains/group/commands/change_principals/test/unit/main.js`,
  `services/core/domains/group/commands/change_principals/blossm.yaml`
- Assumed: the generated steps against real stores and the real
  `group.apply-principal`, which only a build runs. One root named twice in
  one request with a different service or network.
- Risks: `services/core/RISKS.md` (Group, Principal)

### C.core.group.apply-principal

- Procedure: `services/core/domains/group/commands/apply_principal`
- Caller: internal only, no gateway route. Called by
  `group.change-principals`, and pushed the notice of every
  `set-principal-roles` event in core.group.
- Input: no payload. A call names a record in `options`: `slice`, the root
  it is on, and `revision`, its number there, or 400. A notice names the
  event.
- Preconditions: the event named is stored and is a `set-principal-roles`,
  or 404 or 400.
- Result: 204 once the event's work is stored as done, whoever did it.
- Events: principal `set-group-roles` in core.principal, as the step
  `principal-roles`: the group as `subject`, the roles the record says, each
  in the shape the principal store keeps a role in, and the record's
  `revision`. Then `complete-principal-roles` on the record in core.group,
  not numbered, with the event's hash and the revision.
- Timing: waits for both writes.
- Idempotency: the step and the completion are each kept once for an event,
  so a second run writes nothing. A finished event answers its stored
  completion.
- Concurrency: the call and the notice run the same steps at one moment and
  one of each is kept. A record's roles written after a later record's are
  a lower revision, and the principal's store leaves what it holds.
- Failure: a step the principal's store refuses leaves the event unfinished:
  the notice is answered 503 and sent again, and a call fails.
- Tests: `services/core/domains/group/commands/apply_principal/test/unit/main.js`,
  `services/core/domains/group/commands/apply_principal/blossm.yaml`
- Assumed: the generated steps against real stores, which only a build runs.
  A notice that is given up on: the record then waits for the same change to
  be sent again.
- Risks: `services/core/RISKS.md` (Principal)

### C.core.group.add-networks

- Procedure: `services/core/domains/group/commands/add_networks`
- Route: `services/core/domains/group/command_gateway#add-networks`
- Caller: an admin on the group's list, in a session that came through a
  network the group lets in, or 403. `strict`, `privileges: none`, needs
  `principal` in the token and a root.
- Input: `networks` (domains, or 400). At most 20 a request, or 400.
- Preconditions: none besides the caller's.
- Result: 202, or 204 when every network is already in.
- Events: `add-networks` on the group root, numbered, in core.group.
- Timing: written before the answer. The network's gateways count the group's
  roles from then on.
- Idempotency: a repeat finds the networks in and answers 204.
- Concurrency: of two changes to one group at once, one is answered 412.
- Failure: a store failure is thrown and nothing changes.
- Tests: `services/core/domains/group/commands/add_networks/test/unit/main.js`,
  `tools/e2e/scenarios/8_networks.mjs`
- Assumed: what a network that is let in can then do. Only one network is
  deployed.
- Risks: `services/core/RISKS.md` (Group)

### C.core.group.remove-networks

- Procedure: `services/core/domains/group/commands/remove_networks`
- Route: `services/core/domains/group/command_gateway#remove-networks`
- Caller: as for `add-networks`.
- Input: `networks` (strings). At most 20 a request, or 400. Unlike
  `add-networks` nothing checks that each is a domain: one that is not is
  simply not in the group.
- Preconditions: the network the admin is acting through is not among them, or
  400.
- Result: 202, or 204 when none of them is in.
- Events: `remove-networks` on the group root, numbered, in core.group.
- Timing: written before the answer. The members list and member changes
  close to that network at once. Its gateways go on counting the group's roles
  for up to five minutes.
- Idempotency: a repeat finds the networks out and answers 204.
- Concurrency: of two changes to one group at once, one is answered 412.
- Failure: a store failure is thrown and nothing changes.
- Tests: `services/core/domains/group/commands/remove_networks/test/unit/main.js`,
  `tools/e2e/scenarios/8_networks.mjs`
- Assumed: a request from the removed network in the five minutes after. A
  network that is not a domain.
- Risks: `services/core/RISKS.md` (Group)

### F.core.group.principals

- Procedure: `services/core/domains/group/facts/principals`
- Route: `services/core/domains/group/fact_gateway#principals`
- Caller: through the route (`strict`, `privileges: none`, the group's root in
  the path): a member of the group, or a node's key whose network the group
  lets in, or 403. Inside the deployment, with no context: projections, to
  find whom to push to.
- Input: the group's root.
- Result: 200. The principals that hold a role in the group, each with its
  roles in it. At most 100 unless streamed. The whole search is held in memory
  either way.
- Failure: a group that does not exist is not found. A store failure is
  thrown: a projection logs it and loses that push.
- Tests: `services/core/domains/group/facts/principals/test/unit/main.js`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/6_admins.mjs`
- Assumed: a group of more than 100, or of thousands. A key from another
  network.
- Risks: `services/core/RISKS.md` (Group, Principal)

### S.core.group

- Procedure: `services/core/domains/group/event_store`
- Caller: `group.change-principals`, `group.apply-principal`,
  `group.add-networks` and `group.remove-networks`, inside the deployment. On
  no gateway.
- Input: actions `set-admins`, `set-principal-roles`,
  `complete-principal-roles`, `add-networks`, `remove-networks`. A group's
  state is `admins` (principal roots) and `networks`. A root worked out from
  a group and one principal holds the group's record of that principal:
  `group`, `principal`, the `roles` it is to hold, the `revision` that is,
  and `applied`, the highest revision written to the principal.
- Result: `set-admins` replaces the list whole. `set-principal-roles`
  replaces the record's roles and revision. `complete-principal-roles` keeps
  the highest revision it is sent. A network addition skips what is there, a
  removal what is not.
- Failure: a number already taken is 412, for every event sent with it.
- Tests: `services/core/domains/group/event_store/blossm.yaml`
- Assumed: the list has no size limit. A record is never deleted.
- Risks: `services/core/RISKS.md` (Group, Principal)

## Principal

### F.core.principal.roles

- Procedure: `services/core/domains/principal/facts/roles`
- Route: `services/core/domains/principal/fact_gateway#roles`
- Caller: a session with a principal, for itself. `strict`,
  `privileges: none`, needs `principal` in the token, or 403. Gateways ask it
  with the caller's own token to weigh privileges.
- Input: `query.includes` (optional): subjects to keep, by root, domain and
  service.
- Result: 200. The principal's roles whose subject is on the caller's network.
  A caller from another network is also told its roles in the group its token
  names, if that group is here and lists the caller's network.
- Failure: a principal with no record is not found. A store failure is thrown.
- Tests: `services/core/domains/principal/facts/roles/test/unit/main.js`,
  `tools/e2e/scenarios/1_visitor.mjs`, `tools/e2e/scenarios/2_member.mjs`,
  `tools/e2e/scenarios/3_strangers.mjs`, `tools/e2e/scenarios/4_team.mjs`
- Assumed: a caller from a second network. A role removed while a gateway
  still remembers the old answer.
- Risks: `services/core/RISKS.md` (Principal)

### F.core.principal.groups

- Procedure: `services/core/domains/principal/facts/groups`
- Route: `services/core/domains/principal/fact_gateway#groups`
- Caller: a session with a principal, for itself. `strict`,
  `privileges: none`, needs `principal` in the token. A grouped view store
  asks it on every read.
- Input: none.
- Result: 200. Each group the principal holds a role in, once. Empty for a
  principal with no roles or no record.
- Failure: a store failure is thrown, and a grouped view read then fails.
- Tests: `services/core/domains/principal/facts/groups/test/unit/main.js`,
  `tools/e2e/scenarios/2_member.mjs`, `tools/e2e/scenarios/4_team.mjs`,
  `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: a principal in very many groups.
- Risks: `views/RISKS.md`

### S.core.principal

- Procedure: `services/core/domains/principal/event_store`
- Caller: `session.save` through the challenge, `account.register`,
  `group.apply-principal` and `key.create`, inside the deployment. On no
  gateway.
- Input: actions `add-roles`, `remove-roles`, `set-subject`,
  `set-group-roles`. A role is an id and a subject (root, domain, service,
  network). Indexed by subject and by `roles.subject.root`.
  `set-group-roles` holds a group as `subject`, every role held in it and a
  `revision`. The state also keeps `groupRoleRevisions`: for each group, the
  highest revision written.
- Result: `add-roles` skips roles held, `remove-roles` skips roles not held,
  `set-subject` replaces the subject. Both leave out any role whose subject
  is a group: only `set-group-roles` changes those. It replaces everything
  held in its group with its roles and keeps its revision, also when it
  holds nothing. A lower revision than the one kept for the group changes
  nothing. The same revision is written again as it is. To compare them a
  role's five parts are joined by colons, and a role that is added, or kept
  through a removal, is rebuilt by splitting at the colons again. A part
  that holds a colon is therefore stored cut short and shifted, and two
  different roles can join to the same text and be taken for one. Nothing
  refuses such a part.
- Failure: a number already taken is 412 (only a merge numbers its event).
- Tests: `services/core/domains/principal/event_store/blossm.yaml`
- Assumed: a colon in a role part: no part written today holds one, and no
  test tries. A group's revision is never deleted.
- Risks: `services/core/RISKS.md` (Principal)

## Role

### F.core.role.permissions

- Procedure: `services/core/domains/role/facts/permissions`
- Route: `services/core/domains/role/fact_gateway#permissions`
- Caller: any valid access token. `strict`, `privileges: none`. A gateway asks
  it about a role that no role file names.
- Input: `query.id` (the role's id).
- Result: 200. The permissions of the role with that id on the caller's
  network. 400 when there is none.
- Failure: a store failure is thrown.
- Tests: `services/core/domains/role/facts/permissions/test/unit/main.js`
- Assumed: any live request. No command writes a role, and no role handed out
  today is missing from the role files.
- Risks: `services/core/RISKS.md` (Principal)

### S.core.role

- Procedure: `services/core/domains/role/event_store`
- Caller: the `role.permissions` fact, and every gateway's build tests. No
  command of this repository writes to it. On no gateway.
- Input: actions `create`, `add-permissions`, `remove-permissions`. Indexed by
  `network`.
- Result: `create` merges its payload. The other two add and take permissions,
  skipping what is there or not there. To compare them a permission's service,
  domain and privilege are joined by colons, and one that is added, or kept
  through a removal, is rebuilt by splitting at the colons again. A part that
  holds a colon is therefore stored cut short and shifted, and two different
  permissions can join to the same text and be taken for one. Nothing refuses
  such a part.
- Failure: a number already taken is 412.
- Tests: `services/core/domains/role/event_store/blossm.yaml`
- Assumed: a colon in a permission's part: no test tries one. No command
  writes to this store, so nothing does today.
- Risks: `services/core/RISKS.md` (Principal)

## Scene

### C.core.scene.register

- Procedure: `services/core/domains/scene/commands/register`
- Route: `services/core/domains/scene/command_gateway#register`
- Caller: through the route (`strict`, `privileges: none`, `vouched`): a
  user's token together with a token this network issued to a node of the
  user's network, or 403. Both tokens must name that network: two that name
  none do not agree. Inside the deployment: a command that owns the
  subject, such as `node.register`.
- Input: `subject` (`root`, `domain`, `service`, and `network`, which must be
  the caller's network). An internal caller may pass the option
  `completeOnly`.
- Preconditions: the subject's domain is not `key`, `connection`, `account` or
  `origin`,
  or 400. The caller has a principal or a session, or 403. A subject that
  already has a scene is refused with 409, unless the caller's principal
  founded it or the caller's session is the one it was registered from.
- Result: 202. Body: `receipt.scene` and `receipt.group`. For a session with
  no principal also `receipt.principal`, the new `context`, and cookie
  `access` from `session.access`, expiring exactly when the caller's token
  does. Whoever registered the scene gets the same receipt by asking again,
  and a session that still has no principal in its token gets the context
  and a newly signed cookie again. With `completeOnly` the receipt is the
  same and no context or token is given.
- Events: `register` on the scene root, numbered 0, in core.scene, which adds
  the scene's group to the event. It holds the subject, the group, the
  founding principal, the network the group lets in, and a hash of the
  session it came from. Then, as steps: `group-foundation`, a call to
  `group.change-principals` with `operation: set`, the founder as
  GroupMember and GroupAdmin and the founding network, which makes the
  group, writes its record of the founder, its list of admins and its
  network together in core.group, and writes the founder's roles in
  core.principal. No role in a group is written here. `session-upgrade`, a call to `session.upgrade`, only when
  the caller had no principal. Last `complete` on the scene root, numbered
  1, with `source` (the hash of the `register` event), `scene`, `group` and
  `principal`.
- Timing: `register` is written first. The command is then run for that
  stored event, see "A command that runs on an event": by the request, which
  waits for it, and by the event's notice from Pub/Sub. Whichever is second
  finds the work done. Only after `complete` is stored does the request call
  `session.access` and answer. A notice signs nothing.
- Idempotency: the scene root is worked out from the subject, so a second
  registration lands on the same root. Asking again writes no second scene:
  it finishes whatever work is left for the stored `register` event and
  answers as the first time. Each step is kept once by its store.
- Concurrency: of two registrations of one subject at once, one writes the
  scene. The other reads the scene again and is answered as it would be had
  it asked later: with that scene when it has the same founder or comes from
  the same session, which is what the request and the notice of one
  `node.register` are, and 409 otherwise. The request and the notice of one
  scene write the same steps, and both ask for the same group: one makes it
  and the other finds it made. Run both ways at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: if `register` is not written, nothing is. If anything after it
  fails, the request fails with nothing answered; the notice is sent again
  until `complete` is stored, or until about 20 failed tries move it to the
  dead letters, and asking again also carries on from where it stopped. If
  signing fails, everything is written and asking again gets the token.
- Tests: `services/core/domains/scene/commands/register/test/unit/main.js`,
  `services/core/domains/scene/commands/register/blossm.yaml`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: the route itself. No second network exists to vouch, so e2e
  reaches this command through `node.register` only. Pub/Sub delivering the
  notice to the deployed command, and a notice that ends in the dead letters.
  `node.register` is the one caller that passes `completeOnly`.
- Risks: `services/core/RISKS.md` (Scene)

### C.core.scene.delete

- Procedure: `services/core/domains/scene/commands/delete`
- Route: `services/core/domains/scene/command_gateway#delete`
- Caller: an admin on the list of the scene's group, or 403. `strict`,
  `privileges: delete`, which the gateway weighs over every role the caller
  holds anywhere. Needs `principal` in the token.
- Input: `scene` (`root` a uuid, `service`, `network`).
- Preconditions: the scene's registration is finished, or 409 with
  `reason: registering`, checked before the group is read: a scene that
  has no `complete` yet. A delete there would take the number its
  `complete` is written at. A scene already deleted answers 204.
- Result: 202, answered only once the delete is written. From then every
  token for the scene is refused with 401 on strict routes. `terminate` and
  `change-scene` still work.
- Events: `delete` on the scene root, numbered with the number after the
  scene's last event, in core.scene.
- Timing: the delete is written before the answer. Nothing is queued.
- Idempotency: a repeat reads the scene as deleted, writes nothing and
  answers 204, whatever idempotency value is sent.
- Concurrency: of two at once, one writes the delete and is answered 202.
  The other reads the scene again, finds it deleted and is answered 204. A
  delete whose number was taken by anything else checks everything again
  before it writes at the next number; a third refusal is answered 412. Run
  at one moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: a delete the store refuses or does not take is thrown, and the
  scene stays. No 202 is given for a delete that is not written.
- Tests: `services/core/domains/scene/commands/delete/test/unit/main.js`,
  `services/core/domains/scene/commands/delete/blossm.yaml`,
  `tools/e2e/scenarios/4_team.mjs`
- Assumed: a caller demoted within the gateway's five minutes (the command's
  own check refuses them).
- Risks: `services/core/RISKS.md` (Scene, Principal)

### F.core.scene.deleted

- Procedure: `services/core/domains/scene/facts/deleted`
- Route: `services/core/domains/scene/fact_gateway#deleted`
- Caller: a session in a scene. `strict`, `privileges: none`, needs `scene` in
  the token. Every strict gateway also asks it on each request that carries a
  scene.
- Input: none. The scene and the principal are the token's.
- Result: 200. `true` for a deleted scene. `false` when the principal holds a
  role in the scene's group. Otherwise 401, which ends the session at the
  gateway.
- Failure: a store failure is thrown. A gateway that cannot get an answer
  does not let the request through.
- Tests: `services/core/domains/scene/facts/deleted/test/unit/main.js`,
  `tools/e2e/scenarios/4_team.mjs`
- Assumed: what a gateway answers while this fact is down.
- Risks: `services/core/RISKS.md` (Principal)

### S.core.scene

- Procedure: `services/core/domains/scene/event_store`
- Caller: `scene.register`, `scene.delete`, `session.change-scene` and the
  `deleted` fact, inside the deployment. Its events feed the `scenes`
  projection. On no gateway. Each `register` event's notice is pushed to
  `scene.register`.
- Input: actions `register`, `complete`, `delete`. State is `subject`,
  `group`, `principal` (the founder), `foundingNetwork`, `initiator` (a hash
  of the session that registered), after `complete` its `source` (the hash of
  the `register` event) and `scene`, and `deleted`.
- Result: each action's payload is merged over the state. The store keeps
  one `complete` per `register` event for the command.
- Failure: a number already taken is 412, which is what refuses a second
  scene for one subject and the later of two deletes at once. `register` is
  numbered 0 and `complete` 1, so both are written before `scene.register`
  answers. `delete` is numbered, so it is written before `scene.delete`
  answers.
- Tests: `services/core/domains/scene/event_store/blossm.yaml`
- Assumed: none noted.
- Risks: `services/core/RISKS.md` (Scene)

## Node

### C.system.node.register

- Procedure: `services/system/domains/node/commands/register`
- Route: `services/system/domains/node/command_gateway#register`
- Caller: a session, with or without a principal. `strict`,
  `privileges: none`. Needs `session` in the token, or 403: a node's key or
  connection can't register a node.
- Input: `network` (a domain, lowercased) and `headers.idempotency`, a value
  the caller makes up and sends again if it has to ask again. Nothing checks
  the network is the caller's to name: `verify` does that.
- Preconditions: an idempotency value, or 400 with
  `reason: idempotency-required` and nothing written. A value this session
  already registered another network with is refused with 409.
- Result: 202. Body: `receipt.node`, `receipt.scene`, `receipt.group`, and
  for a session that had no principal when it registered `receipt.principal`,
  the new `context`, and cookie `access` from `session.access`, expiring
  exactly when the caller's token does. Asking again with the same value and
  network gets the same receipt, and a newly signed cookie where the first
  answer had one.
- Events: `register` on the node root, numbered 0, in system.node, holding
  the network. Then, as the step `scene-register`, a call to
  `scene.register` with `completeOnly` for a scene of the node, with the
  context of the session that registered: everything that command writes.
  Last `complete` on the node root, numbered 1, with `source` (the hash of
  the `register` event), `node`, `scene`, `group`, and `principal` when the
  session was given one.
- Timing: `register` is written first. The command is then run for that
  stored event, see "A command that runs on an event": by the request, which
  waits for it, and by the event's notice from Pub/Sub. Whichever is second
  finds the work done. Only after `complete` is stored does the request call
  `session.access` and answer. A notice signs nothing.
- Idempotency: the node root is worked out from the session's root and the
  idempotency value (SHA-256, shaped as a uuid), so a second try lands on
  the same node: it finishes whatever work is left for the stored `register`
  event and answers as the first time. The scene's root is worked out from
  the node's, so the step finds its scene again too. Another value, or
  another session with the same value, registers another node. The command
  writes the value nowhere. The runtime keeps it in the idempotency key of
  the `register` event, see "Idempotency" above.
- Concurrency: of two requests with the same value at once, one writes
  `register`. The other reads the node again and is answered as it would be
  had it asked later: with that node for the same network, and 409 for
  another. The request and the notice of one node write the same steps, and
  both ask `scene.register` for the node's scene, which answers both with
  the one scene. Run both ways at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: if `register` is not written, nothing is. If anything after it
  fails, the request fails with nothing answered; the notice is sent again
  until `complete` is stored, or until about 20 failed tries move it to the
  dead letters, and asking again with the same value also carries on from
  where it stopped. If signing fails, everything is written and asking again
  gets the token.
- Tests: `services/system/domains/node/commands/register/test/unit/main.js`,
  `services/system/domains/node/commands/register/blossm.yaml`,
  `tools/e2e/scenarios/4_team.mjs`, `tools/e2e/scenarios/5_node.mjs`,
  `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: Pub/Sub delivering the notice to the deployed command, and a
  notice that ends in the dead letters. Two requests with the same value at
  once against the real store. A caller that asks again with a value after
  its session has ended. Nothing limits how many nodes one session
  registers.
- Risks: `services/system/RISKS.md` (Node)

### C.system.node.verify

- Procedure: `services/system/domains/node/commands/verify`
- Route: `services/system/domains/node/command_gateway#verify`
- Caller: an admin of the group of the node's scene, in that scene. `strict`,
  `context: group`, `subject: node`, `privileges: update`. Needs `node` in the
  token.
- Input: none. The node is the token's.
- Preconditions: the node's registration is finished, or 409 with
  `reason: registering`: a node with no `complete` yet. A verify there would take
  the number its `complete` is written at. The DNS of the node's network
  holds `_blossm.<network> TXT "blossm-node=<node root>"`, or 400 with the
  record that is needed. No DNS is asked when `NODE_ENV` is `local`.
- Result: 202, or 200 for a node already verified and healthy (not failing
  re-verification or suspended). Body, both times:
  `network`, the network the node was registered for, and nothing else. It
  is the network the 400 names in its record.
- Events: `verify` on the node root, numbered, in system.node (clears any
  `verificationFailingSince` or `suspended` state).
- Timing: written before the answer.
- Idempotency: a repeat finds a healthy node verified and answers 200.
- Concurrency: of two at once, one writes `verify` and is answered 202. The
  other reads the node again, finds it verified and is answered 200. A
  third refusal of the number is answered 412. Run at one moment in
  `tools/test/concurrent_runs.test.mjs`.
- Failure: a DNS lookup that fails counts as no record, 400.
- Tests: `services/system/domains/node/commands/verify/test/unit/main.js`,
  `services/system/domains/node/commands/verify/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`, `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: a domain that changes hands is caught on the next daily
  `node.reverify` cycle and suspended after the 7-day grace period. An admin
  demoted within the gateway's five minutes.
- Risks: `services/system/RISKS.md` (Node), `services/core/RISKS.md` (Principal)

### C.system.node.reverify

- Procedure: `services/system/domains/node/commands/reverify`
- Caller: Cloud Scheduler daily cron (OIDC service account) or internal
  operator trigger. On no gateway.
- Input: none (`payload: {}`).
- Preconditions: queries all `system.node` aggregates and processes every node
  that holds `verified` and `network`.
- Result: 200 (or 500 if any unexpected per-node storage write fails, while
  continuing through remaining nodes). Body: `{ checked, recovered, failing,
  suspended, errors }`.
- Events: `record-verification-failure` on first failed DNS check, `suspend`
  once continuous failure reaches 7 days (`GRACE_PERIOD_MS`), or `verify` when
  a failing or suspended node restores its `_blossm.<network>` TXT record. All
  numbered on the node root in `system.node`.
- Timing: written per node during the sweep before the summary response.
- Idempotency: re-running within the grace window or after suspension writes no
  duplicate failure or suspension events; healthy nodes write nothing.
- Concurrency: retries 412 number conflicts up to 3 times and re-reads current
  state before deciding each write.
- Failure: DNS lookup failures or timeouts (5s) count as invalid DNS; storage
  errors increment `errors` without aborting remaining nodes.
- Tests: `services/system/domains/node/commands/reverify/test/unit/main.js`,
  `services/system/domains/node/commands/reverify/blossm.yaml`
- Assumed: daily Cloud Scheduler trigger is configured in the target GCP
  environment.
- Risks: `services/system/RISKS.md` (Node)

### S.system.node

- Procedure: `services/system/domains/node/event_store`
- Caller: the node commands (`register`, `verify`, `reverify`), `key.create`,
  and `key.state`, inside the deployment. On no gateway. Each `register`
  event's notice is pushed to `node.register`, and each `suspend` notice is
  pushed to `updates.push`.
- Input: actions `register`, `complete`, `verify`,
  `record-verification-failure`, `suspend`. State is `network`, after
  `complete` its `source` (the hash of the `register` event), `node`,
  `scene`, `group` and `principal` (the one made for a session that had
  none), `verified`, and optional `verificationFailingSince` and `suspended`.
  A fresh `verify` clears `verificationFailingSince` and `suspended`.
- Result: each action's payload is merged over the state (`verify` clears
  failure and suspension keys). The store keeps one `complete` per `register`
  event for the command.
- Failure: a number already taken is 412. `register` is numbered 0 and
  `complete` 1, so both are written before `node.register` answers.
- Tests: `services/system/domains/node/event_store/blossm.yaml`
- Assumed: none noted.
- Risks: `services/system/RISKS.md` (Node)

## Key and connection

### C.system.key.create

- Procedure: `services/system/domains/key/commands/create`
- Route: `services/system/domains/key/command_gateway#create`
- Caller: an admin of the group of the node's scene, in that scene. `strict`,
  `context: group`, `subject: node`, `privileges: create`. Needs `node` and
  `group` in the token.
- Input: `name` (string), `roles` (NodeNetwork).
- Preconditions: the token's scene is of a node, and the node is verified and
  not suspended, or 403.
- Result: 202. Body: the key's `root`, its `secret` (40 characters, shown this
  once and kept only as a hash) and `receipt.key`. Answered only once the
  key, its principal's roles and `complete` are written, so the key works for
  the very next request.
- Events: `create` on a new key root in system.key, numbered 0, with the hash
  of the secret, the key's principal and the role ids asked for. Then, as the
  step `principal-setup`, `add-roles` (the roles asked for over the node) and
  `set-subject` on that principal in core.principal, written together. Then,
  as the step `group-member`, a call to `group.change-principals` with
  `operation: set` and the principal as GroupMember of the scene's group,
  which writes the group's record of it and the role. Then `complete` on the key root, numbered
  1, with `source` (the hash of the `create` event), `key` and `principal`.
  The secret is in no event and no step.
- Timing: `create` is written first. The command is then run for that stored
  event, see "A command that runs on an event": by the request, which waits
  for it, and by the event's notice from Pub/Sub. Whichever is second finds
  the work done. The secret is put in the answer after `complete` is stored,
  from the request's memory.
- Idempotency: none for a request. Each call makes a new key, principal and
  secret, whatever idempotency value is sent. The work for one `create` event
  is done once: its first step is kept once by its store, and its second
  finds the key a member and writes nothing.
- Concurrency: does not arise between requests, the roots are new. The
  request and the notice of one key write the same steps, and both ask for
  the key's place in the group, which is written once. Run at one moment
  in `tools/test/concurrent_runs.test.mjs`.
- Failure: if `create` is not written, nothing is and the request fails. If
  anything after it fails, the request fails without answering a secret, and
  the notice is sent again until the key has its roles and `complete`, or
  until about 20 failed tries move it to the dead letters. A key that is
  completed this way has its roles and no one holds its secret, which cannot be
  worked out or answered again: the caller makes another key. The same holds
  for an answer that is lost on its way to the caller.
- Tests: `services/system/domains/key/commands/create/test/unit/main.js`,
  `services/system/domains/key/commands/create/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`, `tools/e2e/scenarios/7_scenes.mjs`
- Assumed: Pub/Sub delivering the notice to the deployed command, and a
  notice that ends in the dead letters. Nothing limits how many keys a node
  has, or removes a key nobody holds the secret of.
- Risks: `services/system/RISKS.md` (Key and connection, Node)

### C.system.key.revoke

- Procedure: `services/system/domains/key/commands/revoke`
- Route: `services/system/domains/key/command_gateway#revoke`
- Caller: as for `key.create`, with the key's root.
- Input: none besides the root.
- Preconditions: the key belongs to the node the session is in, or 403.
- Result: 202, answered only once the key is revoked, what it held is taken
  away and `complete-revocation` is stored. From the moment `revoke` is
  stored the key authenticates nothing, and a connection token it opened is
  refused on strict routes, whether or not the rest has happened. 204 for a
  key that is already revoked, once the same is true of it.
- Events: `revoke` on the key root, numbered, in system.key. It names what is
  to be taken away, as references: the key's principal, the node and the
  scene's group, and its own number. The command is then run for that
  stored event, by the request before it answers and by the event's notice,
  in three steps that are each kept once: `node-role` writes the principal's
  `remove-roles` (NodeNetwork over the node) in core.principal;
  `group-membership` calls `group.change-principals` with `operation: set`
  and the principal holding nothing in the scene's group, which writes the
  group's record of it, takes it off the list of admins if it was promoted,
  and takes its roles; `complete` writes `complete-revocation` on the key,
  numbered right after `revoke`, with the `revoke` event's hash. No role in
  a group is written here.
- Timing: everything above is stored before a 202 or 204. Nothing is queued.
- Idempotency: a repeat on a revoked key writes no second `revoke`. It runs
  the stored `revoke` event's work again from the number that event names:
  steps already kept are not written again, and a revocation already
  finished is answered 204 with nothing written.
- Concurrency: of two requests at once, one writes `revoke` and the other is
  answered 412; asked again it is answered 204. The request and the notice
  of one revocation, and two notices of it, write each step once. Run at one
  moment in `tools/test/concurrent_runs.test.mjs`.
- Failure: if the revocation is refused nothing else is written. When a step
  fails after it, the request fails with the key revoked, and the event's
  notice does the rest, sent again until `complete-revocation` is stored,
  as does the request made again. Stopped before each step in turn, and
  finished each way, in `tools/test/concurrent_runs.test.mjs`.
- Tests: `services/system/domains/key/commands/revoke/test/unit/main.js`,
  `services/system/domains/key/commands/revoke/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`
- Assumed: revoking a key that is the group's only listed admin. An updates
  stream the key's connection holds open. A notice that fails about 20 times.
  A key revoked before its own setup finished.
- Risks: `services/system/RISKS.md` (Key and connection),
  `services/core/RISKS.md` (Principal)

### F.system.key.state

- Procedure: `services/system/domains/key/facts/state`
- Caller: internal only, no gateway route. Gateways of this deployment ask it
  to check a Basic key and to tell whether a key is still good, and the
  `valid` fact asks it for the same.
- Input: the key's root.
- Result: 200. The key's root, the hash of its secret, its scene, principal,
  network and domain. 401 "This key isn't valid." for a revoked key, and the
  same for a key whose stored scene is deleted, has no events, or has a
  group the key's stored principal holds no role in: after the revoked
  check the fact asks `scene.deleted` with the key's own scene and
  principal, on every request, and answers only when that says `false`.
- Failure: a key that does not exist is not found. A failure of the key
  store, or of `scene.deleted` other than its 401 and 404, is thrown, and
  the gateway does not let the request through.
- Tests: `services/system/domains/key/facts/state/test/unit/main.js`,
  `services/system/domains/key/facts/state/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`
- Assumed: a gateway whose core network is another network. It cannot read
  this fact.
- Risks: `services/system/RISKS.md` (Key and connection)

### F.system.key.valid

- Procedure: `services/system/domains/key/facts/valid`
- Route: `services/system/domains/key/fact_gateway#valid`
- Caller: a session of another network, or that network's gateway with its
  visitor's token, at `GET f.key.system.<this network>/valid`.
  `protection: context`: no token is asked for, and one that is sent is read
  when this network signed it, names this network among its audiences and
  has not expired, which a token `session.start` signs for another network
  does. Inside the deployment `session.start` asks it about the key in its
  caller's token, or the `origin` of that token's session, sent as the
  context's `origin`.
- Input: the `origin` of the token's context, which only `session.start`
  writes. A root in the path, a query and the context's `key` are not read,
  so a caller names no key but the one its own session came from.
- Result: 200, `valid: true` or `valid: false` and nothing else, with
  `Cache-Control: no-store`. A key is valid when the `state` fact answers for
  its root, which is what a strict route's key check asks, so a key is
  refused here exactly when it is there: `false` when `state` answers 401
  (revoked, or its scene deleted or closed to it) or 404 (no such key), and
  for an origin with no root, an empty one or one that is not a string,
  without asking. The same `false` answers a request with no token, with a
  token that is not good, with a session that came from no key and with a
  connection's own token. Nothing is remembered between requests.
- Failure: any other failure of `state` is thrown, 500 at the gateway, and
  the caller does not take it for an answer. A token the gateway cannot
  check is a 5xx too, never `valid: false`. A gateway of another network
  that asks takes only a 200 holding `valid`, a boolean, and nothing else:
  anything different refuses its request with a 500.
- Tests: `services/system/domains/key/facts/valid/test/unit/main.js`,
  `services/system/domains/key/facts/valid/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`
- Assumed: the gateway itself, and the gateways that ask. That it sends the
  fact the context of a good token and none for a refused one, fails for
  one it cannot check, and puts a caller's query where the fact
  does not read a context from, is read from the Toolbox packages and run
  only by a build and by the e2e scenario. `tools/test/concurrent_runs.test.mjs`
  asks the fact with the contexts such a gateway would send.
- Risks: `services/system/RISKS.md` (Key and connection)

### S.system.key

- Procedure: `services/system/domains/key/event_store`
- Caller: the key commands and the `state` fact, inside the deployment. On no
  gateway. The `valid` fact reads it only through `state`. Each `create`
  event's notice is pushed to `key.create`, and each `revoke` event's to
  `key.revoke`.
- Input: actions `create`, `complete`, `revoke`, `complete-revocation`. State
  holds the hash of the secret, never the secret, the role ids asked for,
  after `complete` its `source` (the hash of the `create` event) and `key`,
  after `revoke` the time and `cleanup` (the `revoke` event's number and
  references to the principal, node and group), and after
  `complete-revocation` `cleaned` (the hash of the `revoke` event).
- Result: each action's payload is merged over the state. The store keeps one
  `complete` per `create` event and one per `revoke` event for the commands.
- Failure: a number already taken is 412. `create` is numbered 0 and
  `complete` 1, so both are written before `key.create` answers. `revoke`
  takes the next number and `complete-revocation` the one after.
- Tests: `services/system/domains/key/event_store/blossm.yaml`
- Assumed: none noted.
- Risks: `services/system/RISKS.md` (Key and connection)

### C.system.connection.open

- Procedure: `services/system/domains/connection/commands/open`
- Route: `services/system/domains/connection/command_gateway#open`
- Caller: a node's key, as HTTP Basic `<key root>:<secret>`. `strict`,
  `basic`, `context: node`, `privileges: create`, which the NodeNetwork role
  gives.
- Input: none.
- Preconditions: the caller is a key and not a connection, or 403. A
  connection's own token cannot open another. A wrong secret is 401.
- Result: 200. Body: `token` (network, key `access`, and a token good for 90
  days that carries the key's context and a new connection) and
  `receipt.connection`. No cookie is set.
- Events: none. A connection is kept nowhere.
- Timing: nothing is written.
- Idempotency: none. Each call makes a new connection token.
- Concurrency: does not arise.
- Failure: if signing fails no token is answered.
- Tests: `services/system/domains/connection/commands/open/test/unit/main.js`,
  `tools/e2e/scenarios/5_node.mjs`
- Assumed: nothing limits how many connections a key opens. A token a key
  opened cannot be ended by itself, only by revoking the key.
- Risks: `services/system/RISKS.md` (Key and connection)

## Updates

### C.system.updates.create-token

- Procedure: `services/system/domains/updates/commands/create_token`
- Route: `services/system/domains/updates/command_gateway#create-token`
- Caller: any valid access token. `strict`, `privileges: none`.
- Input: none.
- Result: 200. Body: `token`, signed with `jwt/updates`, with the caller's
  context, issuer, subject and audience. It expires one hour after the
  request is read, or exactly when the access token does if that is sooner,
  however long signing takes. No cookie is set.
- Preconditions: none.
- Events: none.
- Timing: nothing is written.
- Idempotency: none. Each call makes a new token.
- Concurrency: does not arise.
- Failure: if signing fails no token is answered.
- Tests: `services/system/domains/updates/commands/create_token/test/unit/main.js`
- Assumed: the route itself, no e2e scenario calls it. The token is not ended
  when its session is.
- Risks: `services/system/RISKS.md` (Updates)

### C.system.updates.push

- Procedure: `services/system/domains/updates/commands/push`
- Route: `services/system/domains/updates/command_gateway#push`
- Caller: through the route (`strict`, `context: node`, `privileges: create`):
  a node's connection, which reaches only channels of its own network. Inside
  the deployment, with no context: projections, for this network (batched via
  Cloud Tasks). Also invoked by Pub/Sub on `terminate.session.core`,
  `compromise.session.core` and `revoke.key.system` (`store: false`).
- Input: `name` (the view), `id`, `type` (create, update, delete), and
  optionally `view`, `context`, `principal` or `principals`, `key` or `keys`,
  and `trace`. For event notices: the source event's root and headers.
- Preconditions: the parts make valid channel names, or 400.
- Result: 204. Publishes chunked update envelopes (under 7,500 UTF-8 bytes,
  dropping oversized `view` payloads as invalidation hints) or session/key close
  control frames onto `blossm_updates` via PostgreSQL `pg_notify` (default) or
  Redis `PUBLISH` (when `REDIS_CONNECTION` is set).
- Events: none (`store: false`).
- Timing: writes to PostgreSQL `pg_notify` or Redis `PUBLISH` directly.
- Idempotency: none. A repeat pushes again.
- Concurrency: does not arise.
- Failure: a bus failure is thrown. A projection logs it and carries on: the
  view stays written and the hint is lost.
- Tests: `services/system/domains/updates/commands/push/test/unit/main.js`,
  `services/system/domains/updates/commands/push/blossm.yaml`,
  `tools/e2e/scenarios/5_node.mjs`
- Assumed: a client receiving the push in the cloud.
- Risks: `services/system/RISKS.md` (Updates)

### fact-gateway.system.updates

- Procedure: `services/system/domains/updates/fact_gateway`
- Route: `services/system/domains/updates/fact_gateway#channel`
- Caller: whoever holds an updates token. `strict`, `privileges: none`,
  `key: updates`, `local: true`. Any origin is allowed.
- Input: `query.network` (this network or the core network), `query.name`,
  and optionally `query.context` (a context the token holds) and `query.key`.
  Names are letters, digits, `-` and `_`. Anything else is 403.
- Result: 200 as a native Cloud Run SSE stream (`text/event-stream`) served
  directly by the gateway (`timeout: 3600s`, `concurrency: 500`), backed by
  PostgreSQL `LISTEN blossm_updates` (or optional Redis `SUBSCRIBE`), with a
  25-second `: keep-alive` comment, a 5-minute TTL (`event: reconnect`),
  clean `SIGTERM` drain, and immediate stream closure on session termination or
  key/origin revocation.
- Failure: a view gateway or bus failure is thrown and no stream opens. On
  `LISTEN` reconnect, active streams receive `event: reconnect` and close so
  clients re-fetch.
- Tests: `services/system/domains/updates/fact_gateway/test/unit/services.js`
- Assumed: live SSE fan-out across multiple Cloud Run instances in the cloud.
- Risks: `services/system/RISKS.md` (Updates)

## Email

### C.comms.email.send-auth-code

- Procedure: `services/comms/domains/email/commands/send-auth-code`
- Caller: Pub/Sub, with the notice of each `issue` event of core.challenge.
  No gateway route, and no command calls it. A request that is not a notice
  is refused with 400 and sends nothing.
- Input: the stored `issue` event the notice names. Its `delivery` is
  decrypted with the `email/address` key into `from`, `to`, `subject` and
  `message`. An `issue` event with no `delivery` is a challenge that is
  mailed to nobody: nothing is decrypted or sent, and `complete` is stored
  with `outcome: no-delivery`.
- Preconditions: the mail server accepts the connection, or an error before
  anything is sent.
- Result: 204 to Pub/Sub once the mail server took the mail and `complete` is
  stored. The mail is sent from `<from>@blossm.network` whatever the caller's
  network. The sender's name is the network of the `issue` event's context,
  or this service's own when it has none: the network the subject and message
  name. Nothing is answered to `challenge.issue` or to the person signing
  in.
- Events: `complete` in comms.email, on a root that is the `issue` event's
  hash, numbered 0, with `source` (that hash) and `outcome`: `accepted`
  once the mail server took the mail, or `no-delivery` for a challenge
  that is mailed to nobody. No
  address, code, subject, message or answer of the mail server. Nothing is
  written before the mail is sent.
- Timing: decrypt, check the mail server, send, then store `complete`. This
  happens after the `issue` event is committed and apart from the answer of
  `challenge.issue`: the mail can go out before or after the caller has the
  202.
- Idempotency: by the source event. A notice that arrives after `complete` is
  stored sends nothing.
- Concurrency: two notices of one event that both arrive before `complete` is
  stored both send the mail, with the same code.
- Failure: any failure before `complete` is stored is answered 503 and the
  notice is sent again, see "A command that runs on an event". If the mail
  server took the mail and `complete` was not stored, the next notice sends
  the same mail again. An error carries the mail server's error code and
  nothing else of what it said. A mail that keeps failing ends in the dead
  letters and is never sent: the person asks for a new code.
- Tests: `services/comms/domains/email/commands/send-auth-code/test/unit/main.js`,
  `services/comms/domains/email/commands/send-auth-code/blossm.yaml`,
  `tools/e2e/scenarios/2_member.mjs`
- Assumed: the subscription, its push identity, its retries and the dead
  letters, which only a deployment shows. How long after the commit the mail
  arrives. What the mail server keeps of the recipient.
- Risks: `services/core/RISKS.md` (Challenge)

### C.comms.email.send-security-alert

- Procedure: `services/comms/domains/email/commands/send-security-alert`
- Caller: Pub/Sub push for `core.account` (`set-password`, `enable-two-factor`,
  `disable-two-factor`, `enable-authenticator`, `use-recovery-code`,
  `regenerate-recovery-codes`, `set-email`) and `core.session` (`compromise`).
  On no gateway; direct HTTP requests without an event operation are refused
  with 400.
- Input: the stored security event in `operation.source`.
- Preconditions: resolves the account's encrypted email address (directly or
  via the session aggregate on `session.compromise`). If the account has no
  email, records `no-email` without decrypting or sending.
- Result: 204 once the alert email is accepted by SMTP (or skipped as
  `no-email`) and `complete` is stored in `comms.email`.
- Events: `complete` on `operation.id`, numbered 0, in `comms.email`, holding
  only `{ source, outcome }` with no PII or SMTP details.
- Timing: read aggregate, decrypt email, send via pooled Mailgun SMTP (Ethereal
  in `NODE_ENV=local`), then store `complete`.
- Idempotency: by source event hash (`operation.id`); redelivery after
  `complete` sends nothing.
- Concurrency: concurrent deliveries before `complete` is stored may send the
  same alert twice.
- Failure: resets pooled SMTP transport and throws a redacted error carrying
  only `error.code` so Pub/Sub retries until dead-lettering.
- Tests: `services/comms/domains/email/commands/send-security-alert/test/unit/main.js`,
  `services/comms/domains/email/commands/send-security-alert/blossm.yaml`
- Assumed: Pub/Sub delivery, Mailgun credentials, and SMTP delivery latency.
- Risks: `services/core/RISKS.md` (Account), `services/core/RISKS.md` (Challenge)

### S.comms.email

- Procedure: `services/comms/domains/email/event_store`
- Caller: `send-auth-code` and `send-security-alert`, inside the deployment. On
  no gateway.
- Input: action `complete`. State is `source`, the hash of the triggering event
  the mail was for, and `outcome` (`accepted`, `no-delivery`, `no-email`, or
  `ignored`).
- Result: the payload is merged over the state. The store keeps one
  `complete` per source event for the command.
- Failure: a number already taken is 412. Nothing else reads this store.
- Tests: `services/comms/domains/email/event_store/blossm.yaml`
- Assumed: growth. One root per challenge issued, never removed.
- Risks: none recorded

## Token keys

### F.openid-configuration

- Procedure: `facts/openid_configuration`
- Route: `fact_gateway#openid-configuration`
- Caller: anyone. `protection: none`, served at `/.well-known/openid-configuration`.
- Input: none.
- Result: 200 with OIDC discovery metadata (`issuer`, `jwks_uri`,
  `token_endpoint`, `id_token_signing_alg_values_supported: ["ML-DSA-65"]`,
  `grant_types_supported`) and `Cache-Control: public, max-age=300`.
- Failure: none; built from `process.env.NETWORK`.
- Tests: `facts/openid_configuration/test/unit/main.js`,
  `facts/openid_configuration/blossm.yaml`
- Assumed: custom path routing at `/.well-known/openid-configuration` on the
  deployed gateway.
- Risks: none recorded

### F.jwks

- Procedure: `facts/jwks`
- Route: `fact_gateway#jwks`
- Caller: anyone. `protection: none`, served at `/.well-known/jwks.json`.
- Input: optional `query.key` (`access` or `updates`). Any other value is 404.
- Result: 200 with `{ keys }` (RFC 7517 JWKS of enabled ML-DSA-65 AKP JWKs with
  namespaced kids `access-<version>` and `updates-<version>`) and
  `Cache-Control: public, max-age=300`.
- Failure: a KMS failure is thrown. Each instance caches enabled versions and
  public keys for five minutes.
- Tests: `facts/jwks/test/unit/main.js`, `facts/jwks/blossm.yaml`
- Assumed: a version disabled within the five-minute cache window.
- Risks: `services/core/RISKS.md` (Token signing keys)

## Views

### P.session.sessions

- Procedure: `views/stores/sessions/projection`
- Caller: Pub/Sub, with each `start` event of core.session. A replay plays
  every session again.
- Input: the session's state as it stands when the notice is played.
- Result: one row for the session, holding its `device`, in the context of
  that session alone.
- Failure: a failed play is not acknowledged and Pub/Sub delivers it again
  after 10 to 600 seconds. After about 20 failed attempts the notice is moved
  to `event-dead-letters`, and is closed there by a replay and
  `npm run dead-letters replayed`. A queued write or replay task that fails is
  tried 200 times over about 8 days and then deleted, with one
  `cloud_task_terminal_failure` line in the service's log and nothing that
  brings it back.
- Tests: `views/stores/sessions/projection/blossm.yaml`,
  `tools/e2e/scenarios/9_views.mjs`
- Assumed: how Pub/Sub and the replay's queue order and repeat what they
  deliver: `tools/test/projection_stress.test.mjs` moves each notice and
  queued task itself. A row is never
  removed, also after its session ends. A row's trace names the requests up
  to the start that was played and no later ones, which a replay adds.
- Risks: `views/RISKS.md`

### V.session.sessions

- Procedure: `views/stores/sessions/view_store`
- Route: `views/view_gateway#sessions`
- Caller: a session. `strict`, needs `session` in the token. It is shown only
  rows in its own session's context.
- Input: the view query: `query`, `sort`, `limit` (50 unless given, 10,000 at
  most), `skip`, and an id in the path.
- Result: 200. The caller's own session row. 401 with no token.
- Failure: a store failure is thrown.
- Tests: `views/stores/sessions/view_store/blossm.yaml`,
  `tools/e2e/scenarios/9_views.mjs`
- Assumed: reads at the limits. The unit files under `test/unit` test the
  optional hooks, none of which is in use.
- Risks: `views/RISKS.md`

### P.scenes

- Procedure: `views/stores/scenes/projection`
- Caller: Pub/Sub, with each `register` and `delete` event of core.scene. A
  replay plays every scene again.
- Input: the scene's state as it stands when the notice is played.
- Result: a row holding the scene's `subject`, shown to the scene's group. No
  row for a deleted scene, whichever event is being played. After a write, an
  update is pushed to each principal of the row's groups.
- Failure: a failed play is not acknowledged and Pub/Sub delivers it again,
  and ends in the dead letters, as for `P.session.sessions`. If a group's principals cannot be
  listed, or the push fails, the row stays written and that push is lost. A
  delete pushes nothing.
- Tests: `views/stores/scenes/projection/blossm.yaml`,
  `tools/e2e/scenarios/9_views.mjs`
- Assumed: how Pub/Sub and the replay's queue order and repeat what they
  deliver, as for `P.session.sessions`. A group so large that listing and
  pushing outlast the 60 seconds Pub/Sub waits. A play that read the scene
  before it was deleted and writes after the deletion was played is refused
  by the removed row's mark (`tools/test/projection_stress.test.mjs`).
- Risks: `views/RISKS.md`

### V.scenes

- Procedure: `views/stores/scenes/view_store`
- Route: `views/root_view_gateway#scenes`
- Caller: a session. `strict`. It is shown the rows of the groups its
  principal is in, asked of `principal.groups` on every read. A session with
  no principal is shown none.
- Input: the view query, as for `V.session.sessions`.
- Result: 200. The scenes of the caller's groups. 401 with no token.
- Failure: if `principal.groups` fails the read fails: nothing is shown
  without the answer.
- Tests: `views/stores/scenes/view_store/blossm.yaml`,
  `tools/e2e/scenarios/9_views.mjs`
- Assumed: reads at the limits. A caller in very many groups.
- Risks: `views/RISKS.md`
