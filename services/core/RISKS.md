# Known risks in the core service

Things this service knowingly leaves open, and why. Each entry says what could
happen, who could cause it, and what would have to change for it to matter.
Add to this file whenever a fix leaves something behind; remove an entry when
it is closed.

## Session

- **A scene's subject goes into the token under its own domain name**, and
  gateways read it from there to tell what the scene is of. `change-scene`
  refuses a scene whose subject's name the token already uses, so the entry
  is always the scene's own. A name the token lacks is added: `scene.register`
  refuses the ones that matter today, see Scene below.

- **An account merge that has gone stale ends its answer, and a new code is
  needed.** The merge is worked out when `save` is called and written when
  the code is answered. If the session's principal gained or lost anything in
  between, the merge is refused before anything else is written. That is
  recorded on the challenge as how the answer ended (`complete` with
  `outcome: stale-merge`), so nothing tries it again, and the answer is 409
  with `reason: stale-merge` however often the code is sent. `save` has to be
  called again. The 409 does not clear the challenge cookie: the gateway sets
  and clears cookies only on an answer that succeeds. The cookie is replaced
  by the next challenge, or expires within its hour.
- **The merge is two writes to the principal store**: the account's
  principal gains the roles and the session's gives them up. They are one
  step, written together, and the second is numbered, so a refused merge
  writes neither. That covers every role but those in a group.
- **A session's place in a group is moved after the merge, one group at a
  time.** The merge's events carry no role in a group. Each group the
  session's principal held a role in when `save` was called is moved by
  `group.change-principals` in a step of its own, after the numbered merge
  and before the session is given the account. A sign-in that stops between
  two groups has moved some and not the rest until its notice or the same
  code or password sent again finishes it: both principals belong to the
  one person signing in, and nobody else gains anything in between. What is
  moved is what the session's principal holds in the group when the step
  runs, so a role an admin took away after `save` is not carried over. A
  group joined after `save` is not named and stays with the session's
  principal, which the session no longer uses.
- **A token's `sub` stays the first principal the session had**, also after
  the session takes an account's principal. Nothing decides anything from
  `sub`; code that starts to would read the wrong principal.

- **Two commands on one session at the same moment: one answers 412.**
  Every session event is numbered, so the second to arrive is refused and
  can be sent again. That is what stops two of them from both landing.
  `upgrade` is the exception, because the request and the notice of one
  answer or one registration send it at the same moment: when it is the one
  refused it reads the session again, answers if what it was asked for is
  there, and otherwise writes at the next number. A third refusal in a row
  is passed on.
- **A session is given one account, and its principal can still change.**
  `session.upgrade` refuses an account other than the one the session
  holds, with `reason: session-has-account`, whoever asks and whatever
  token they hold; that is what every sign-in and registration goes
  through. It does not compare principals: a scene registered with a token
  from before a sign-in can still write that token's principal over the
  account's in the stored session. The session's tokens are then refused
  by `session.access`. Answering a new email code for the same account
  writes the account's principal back; a session signed in with a password
  has to be started anew. Nobody else's session or account is touched.
- **A password sign-in's merge is worked out before the password is
  compared.** `session.save` reads the username's account and the two
  principals to work out which roles the session's own principal hands
  over, and passes the events on. It writes nothing and refuses nothing,
  but for a session with a principal of its own a username that has an
  account costs two reads more than one that has none. Whether a username
  is taken is public anyway, see Account.
- **Some password sign-ins hand nothing over.** An account whose setup has
  not finished is signed in to with the session's own roles left where
  they are, since its principal may not exist yet. The roles stay on a
  principal no session holds.
- **A merge that goes stale costs a password sign-in one of its five
  pickups.** The session's principal changed between the merge being
  worked out and written. The sign-in is answered 409 `stale-merge`, and
  the same password sent again is proved again with a new merge. Five such
  in a row, or with other repeats, and the session can no longer be signed
  in with a password.
- **A session whose principal is an account's is given that account by a
  code mailed to any address.** `session.save` with an email, from such a
  session, looks no address up and answers 202 as for any other: the
  challenge carries nothing, and its answered code gives the session the
  account its principal is the subject of. So it tells the session nothing
  about any address, and the address named is sent a sign-in code it did
  not ask for, limited as every code is. Whoever holds such a session's
  token and reads that mailbox is signed a token naming the account, which
  the holder of the session an account was registered from can already
  have by registering again, see Account.
- **A sign-in refused because the session has another account has already
  written what it carried.** An email's code answered, or a password found
  right, on a session that was given another account in the meantime ends
  as `session-has-account`, after the carried events: a new email's account
  is registered, or roles are handed to the account's principal. The
  account is whole and is signed in to from a new session. The same holds
  for a session that ended in the meantime, see Challenge.
- **`terminate` and `change-scene` skip the gateway's session checks.** They
  are routed with `protection: context` so that a session in a deleted scene
  can still leave it and log out. Each refuses a terminated session itself; a
  command added to that gateway the same way must do so too.

- **`session.access` signs the context it is sent**, after checking only
  that its principal and account are the session's. A scene, a group or any
  other field is signed as sent, and so are the issuer, audience and subject
  of the claims. It is on no gateway: whoever may invoke it can mint a token
  for a live session. Keep its invokers to the commands that call it:
  `challenge.answer`, `challenge.password`, `account.register`,
  `scene.register` and `node.register`.

## Scene

- **A person can't register a scene directly.** Inside this network a
  client gets one through the command that owns its subject, such as
  `node.register`. From outside, the gateway's `register` route takes only a
  request that another network vouches for: beside the user's token it must
  carry a token of a node of the user's network, and a node only has a key
  once its network's DNS names it. The subject must be on that network. So
  who may have a scene for a network's subjects is that network's decision:
  its services can register for what they create, or it can pass any user's
  request on. The founder is always the user in the token, never named by
  the caller.
- **A network that vouches can register a scene for any subject it names on
  itself**, real or not, and its node's own token works as the user's. That
  affects only that network's subjects.
- **A subject has one scene, and whoever registers it first founds it.** The
  scene's root is worked out from its subject, so a second registration is
  refused. Two may ask again and are answered with the scene that is there:
  the founder, and the session the scene was registered from, which is known
  by a hash kept in the scene and may never have got the token that names
  the founder. Whoever holds that session's token can therefore be signed a
  token naming the founder, which is the principal the session already has.
  A command that registers a scene for something it creates should do both
  in one go, or another caller can found the scene in between.
- **A scene whose founding cannot be finished stays unfinished until someone
  repairs it.** The scene is written first, and the founder's roles, the
  group's first entries and the session's upgrade follow as steps, tried
  again by the request, by asking again, and by the event's notice about 20
  times before it is set aside in the project's dead letters, where nothing
  alerts anyone yet. Until then the subject has a scene its founder cannot
  enter.
- **A scene's subject can't be called `key`, `connection`, `account` or
  `origin`.** Entering a scene writes the subject into the token under its
  domain name. The gateways read the first two to tell a node from a person,
  account commands act on the third, and `session.start` reads the fourth as
  the key a session of another network comes from. A new command that trusts another name a
  session can lack must add it to this check.

## Challenge

- **`session.save` says the same for an email with an account and one
  without, and does not do the same work.** The answer names only the
  challenge. A known email costs a read of its principal that a new one
  does not, and a new one an encryption, so the time taken can differ. It
  is not measured. `challenge.issue` is on no gateway.
- **A caller is a name made from an address, and the name is all that is
  kept.** A command gateway names each request with an HMAC-SHA-256 of the
  address it came from, under the secret `caller-hmac-key`: an IPv4 address
  whole, an IPv6 address down to its /64. Commands, events and counts hold
  that name and never the address. So everyone behind one shared address,
  and every address of one IPv6 /64, is one caller. Someone who reaches the
  network over IPv4 and over IPv6 has two names and so two of every count.
  Requests whose address can't be read have no name and share one count
  wherever callers are counted. Whoever reads the secret can test a guessed
  address against a stored name, and all IPv4 addresses can be tried, so
  the secret is what keeps a name from being turned back into an address.
  Replacing it gives every caller a new name and starts every count again,
  so it is replaced only when it may have been read. Cloud Run and load
  balancer request logs are written by Google, outside the application, and
  still hold addresses: see `docs/DEVELOPMENT_SETUP.md` for what an operator
  can do about them.
- **A wrong password can be tried five times per caller per username in
  15 minutes, and a caller is an address.** A try whose password is found
  right is taken back from the caller's count. The username has no limit of its
  own, by decision: one would let anyone lock its owner out. So someone
  with many addresses gets five guesses from each. Everyone's tries at a
  username are counted together on one root, and nothing reads that count
  or alerts on it yet. What bounds a spread-out guess is the password's
  length and a rate limit at the edge. Tries with no caller named share
  one count of five per username. The count of everyone's tries is only
  watched: it limits nobody, and it holds right passwords too, since
  nothing is taken back from it.
- **A password whose comparison never finishes holds its place for 15
  minutes.** A password holds a place on its caller's count while it is
  compared, and held and counted places together are never more than
  five, so that no sixth wrong password is ever compared. When the
  instance comparing one is lost, or its place can be neither counted nor
  given back, the place stays held until the time it was held is 15
  minutes past: giving it up sooner could let a comparison still running
  finish as a sixth wrong one. Five such leave that caller refused for
  that username until then, right password or not. It errs towards
  refusing, never towards more guesses.
  `tools/test/stress_invariants.test.mjs` runs it.
- **A password can wait up to about 10 seconds for a place.** While five
  from one caller for one username are being compared, the next reads the
  count every quarter of a second, 40 times, holding its request and
  `session.save`'s, and is then refused uncompared with `requests`. A
  comparison takes about a tenth of a second, so only places that are
  stuck, see above, are waited out. Someone who holds five open that way
  from one address makes later requests from that address for that
  username each hold an instance's slot for those seconds.
- **Someone with the password and not the second proof is made five
  second challenges per caller per account in 15 minutes.** A right
  password is no longer counted as a try, so this is what bounds them:
  `challenge.issue-factor` counts each second challenge it makes, and the
  count is taken back only when that challenge is answered right. It
  bounds sign-ins started and left, codes mailed and sets of five guesses
  at a code, from one address. It does not bound them for the account
  across addresses: each address gets its own five, and a mailed code is
  further held by `challenge.issue`'s limits. Calls with no caller named
  share one count for the account. Calls for one proof, at one moment or
  one after another, are counted once, under the challenge's own root. A
  challenge that could not be made after it was counted stays counted,
  and the same proof asked for again makes it without counting more. The
  count of a challenge that is never answered right stays for its 15
  minutes. A right answer is written only once its count is taken back:
  when that fails the request fails, and the same answer sent again takes
  it back. It is taken back for an app's code found right even when that
  answer then ends as `factor-replayed`.
- **That an unknown username is refused like a wrong password is read from
  the code, not measured.** Each does one read of the account and one
  bcrypt comparison of the same cost, the unknown one against a fixed hash.
  A right password for an account whose setup stopped partway takes longer,
  which only its holder sees.
- **Someone who holds a session's token can use up its five pickups.** A
  password found right can be asked for again five times, right or wrong,
  by the same session. A holder of that session's token who does not know
  the password can spend them, each also counted against their address,
  and the person then has to start a new session. They are signed nothing.
- **Sign-in codes are limited per caller, and a caller is an address.**
  One address gets five requests per email in fifteen minutes; an email gets
  twenty from everyone together. Someone with four or more addresses can
  still use up an email's twenty and lock its owner out for the window, or
  have it sent twenty codes. A rate limit at the edge is what bounds that.
- **Nothing here limits how many addresses one caller has codes sent to.**
  The limits are on a caller together with one address, and on one address:
  none is on the caller alone. One caller can have a code mailed to any
  number of different addresses, five each, by `session.save` from a
  session with or without an account. Only a rate limit at the edge bounds
  that. `account.add-email` is held to five addresses per caller and per
  account, see Account.
- **Callers that arrive through another network's gateway share that node's
  address**, and so one caller count.
- **Request counts are never removed.** There is one small aggregate per
  email and per email and address pair, and the same per username a
  recovery was asked for, whether or not anyone has that username.
- **A challenge that is mailed to nobody is stored as any other.** A
  recovery asked for a username with no account, or no email, makes a
  challenge with a code nobody is sent, kept for good, and its notice has
  the email command store one completion. Five per caller and twenty per
  username in fifteen minutes bound it.
- **A recovery's codes are counted against the username, not the email.**
  So an account's address can be sent twenty recovery codes in fifteen
  minutes by callers who know only the username, beside the twenty sign-in
  codes its own count allows, and using up a username's count keeps its
  owner from asking for a recovery for the window.
- **A code's mail says what the code does, and not who asked.** A
  recovery's says it replaces the password of the reader's account, and an
  added email's that it makes the address the recovery and sign-in address
  of an account. Neither names the account or its username, so someone
  mailed a code to add their address to an account they do not know is
  told only that. Every mail still says the network "uses Blossm for
  sign-in" when it is not Blossm's own.
- **An answer whose carried account events lost their place reads why, and
  two runs can read differently once.** The request's run and the notice's
  each read what holds the email's root. Both conflicts have to be true at
  once, and a third writer has to land between the two reads, for one to
  end `stale-account` and the other `identity-taken`: an added email
  answered after the account changed, while another account is being given
  the same address. The store keeps the first completion, the other run is
  refused for good with 409, "This step already wrote something else", and
  every later answer reads the stored one. Nothing is written either way.

- **A sign-in code can be mailed more than once.** The mail is sent because
  the challenge was saved, and the record that it was sent is written after
  the mail server takes it: written before, a run that stopped in between
  would leave a code that is never sent. So a run that stops after the mail
  server took the mail and before the record is stored, or two deliveries of
  the same notice at one moment, send the mail again. Every copy holds the
  same code, still valid for what is left of its three minutes. Nothing
  short of the mail server recognising a repeat closes it.
- **A mail that cannot be sent is retried about 20 times and then set
  aside**, in the project's dead letters, where nothing alerts anyone yet. The
  person is answered 202 either way and has to ask for a new code.
- **A sign-in that keeps failing after its code was accepted ends in the
  dead letters.** The answer is written first, and what it sets off (the
  carried events, the session's upgrade, the completion) is tried again by
  the request, by the same code sent again, and by the event's notice. A
  fault that does not pass, in the code or in how a store or command is set
  up, fails every try: after about 20 the notice is set aside in the
  project's dead letters, where nothing alerts anyone yet, until an operator
  mends the fault and sends it again. The same code sent again also tries
  again, up to five times while the challenge token lasts.
- **A code answered for a session that has ended has already written what
  its challenge carried.** `session.upgrade` refuses an ended session for
  good, and the answer ends as `session-terminated`, after the carried
  events: a new email's account is registered, or roles are handed to the
  account's principal. The person starts a new session and asks for a new
  code.
- **Someone who holds the challenge token of an accepted answer gets five
  guesses at its six-digit code.** An accepted answer can be picked up with
  the same code, by a caller that never got its response. Each try, right or
  wrong, first writes a numbered `pickup`, and the sixth is refused before
  any comparison. So a holder of that token who does not know the code has
  five chances in a million of being signed the session's token, within the
  token's hour, and can use up the five so that the real user has to ask for
  a new code. The challenge cookie is cleared with the answer, so this needs
  a token taken before then or one whose answer was lost.
- **The code stays in the stored challenge after it has expired.** The
  `issue` event keeps what was mailed, the address and the message with the
  code, encrypted with the `email/address` key. Whoever can read the challenge
  store and decrypt with that key can read old codes and who they were sent
  to. `challenge.issue`, `session.save` and `account.add-email` can only
  encrypt with the key. Five procedures are granted decryption: `send-auth-code`,
  `send-security-alert`, `account.recover-password`, `challenge.issue-factor` and
  `account.enable-email-factor`, each of which reads the one address its
  account holds, to have a code or security alert mailed to it, and stores
  nothing. The email commands are granted
  encryption too, which it does not use: its build encrypts a test delivery
  as the build identity, and a key's use cannot be declared for the build
  alone.
- **A sign-in that began with a mailed code gets up to five guesses at
  the password for each code.** The second challenge of such a sign-in is
  answered with the account's password and stops after five wrong ones,
  and those tries are not counted with `challenge.password`'s. A new code
  for the address starts five more, and an address gets 20 codes in 15
  minutes from everyone. Only someone who reads the account's mailbox gets
  this far, and they can replace the password with it anyway, see Account.
- **A password found right can have a code mailed again and again within
  the address's limits.** A second challenge that ran out is replaced by a
  new one when the same password is sent again, each mailing a code. The
  limits are `challenge.issue`'s for the address, and the password
  proof's five pickups for a session.
- **Whether an email's account asks for a second proof is read when the
  code is found right**, not when it is mailed, so a code mailed before a
  second proof was turned on does not sign in alone. What is left is the
  moment between that reading and the answer being written: a second proof
  turned on in it is not asked for. A sign-in that was finished before
  stays signed in.
- **Answering a challenge from a second network is proven against no such
  network.** A gateway of another network passes `challenge.answer` on to
  this one. Built with a CLI before `@blossm/cli` `0.0.1999` it first tried
  the challenge token against a `jwt/challenge` key of its own, which it
  does not have, and could fail the request with a 500. From `0.0.1999` it
  sends the token on as it came and this network's gateway checks it. That
  is proven by Toolbox's own tests: there is no second network to answer a
  challenge from.

## Account

- **Each run of the stress canary leaves three accounts for good.**
  `tools/stress/canary.mjs` registers three usernames named
  `stress-<run tag>-0` to `-2`, and 35 sessions with their view rows, on
  the development network, the only one it is sent to. Nothing removes an
  account, a username or a session's events, so they stay, and the usernames
  can never be used again. It ends every session and deletes every scene it
  made, and its report lists what it could not. A run uses three of the five
  registrations its address gets in 15 minutes, and one of the five wrong
  passwords each of its own usernames gets, so a second run or an e2e run
  from the same address inside 15 minutes can be refused a registration. It
  is run by hand and is capped at 5,000 requests, so this is clutter and
  not exposure. A network that can be reset whole would remove it.
- **A stress canary's pass says nothing of tasks that ran out of tries.**
  The runner cannot see queues or dead letters, so its own gates end as
  incomplete, and the verdict is made by attaching what the owner's export
  (`npm run stress-evidence`, `tools/stress/README.md`) read from Cloud
  Monitoring: the backlog of every subscription and queue after the drain,
  and what each subscription with a dead-letter policy forwarded to its
  dead letters. Cloud Tasks has no dead letters: a task that runs out of
  its 200 tries, about 8 days, is deleted, and nothing the export reads
  counts those. A service built with `@blossm/cli` `0.0.1998` writes one
  `cloud_task_terminal_failure` line to its log for such a task, which the
  export does not read, and a canary's window is far shorter than the 8
  days a task takes to get there. So a pass shows empty queues, not that
  every task was done. The export reading that line, or a check of every
  task's outcome, would close this.
- **The stress canary's evidence export has not been run against the
  cloud.** Its metric names, their labels, how a sample is timed and how
  pages end are taken from Google's documentation and tested only against
  answers made up from it. For backlog it refuses whatever it cannot read
  rather than writing a zero, so a wrong reading of the documentation there
  should show as a run left incomplete, not as a false pass. The file it
  writes can still be edited by hand before it is attached: nothing signs
  it.
- **A stress canary's zero dead letters can be an absence, not a reading.**
  Cloud Monitoring keeps no series for a subscription that forwarded
  nothing, so the export writes 0 forwards when it finds no point, six
  minutes or more after the drain and with every page, every backlog and
  the listing in order. If the metric's name or its `response_code` label
  is not what the documentation says, or a point shows later than six
  minutes, forwards that happened are written as 0. The backlog of the
  shared `event-dead-letters` subscription is read as well and has to be 0,
  which catches a forward nobody has acknowledged.
- **Reading the account's mailbox is enough to get in, second proof or
  not.** `account.recover-password` replaces the password with a code
  mailed to the address and signs that session in, without a second
  proof: the address is the one the second proof's code would be mailed
  to. So the email second proof protects against a password that leaked,
  and not against a mailbox that was taken. A second proof that does not
  go through the mailbox would change this: an authenticator app does.
  An account whose second proof is an app has its password replaced only
  once the mailed code is followed by a code of the app or a recovery
  code, so a taken mailbox alone gets nothing.
- **A stolen session alone cannot replace a password or turn off an email
  second proof without knowing the current password.** Both `set-password` and
  `disable-two-factor` (for a mailed second proof) require proving the current
  password, rate-limited to 5 tries in 15 minutes per account. A stolen session
  still holds the session's own access until it expires or is ended.
- **Someone who lost both the mailbox and every session cannot turn the
  second proof off**, and nothing here does it for them.
- **Someone who lost the app and every recovery code is locked out for
  good**, signed in or not: a session that is still open cannot turn the
  app off without one of them, the mailbox does not stand in for it, and
  no operator procedure resets it. This is what the app is for, and it is
  the cost.
- **A stolen session cannot set up an authenticator app on a password account
  without knowing the password.** `begin-authenticator` requires the current
  password (rate-limited to 5 tries in 15 minutes per account) whenever the
  account has one; email-only accounts have no password and continue directly.
  A stolen session cannot turn an app off or make new recovery codes without a
  code.
- **`account.verify-authenticator` is the only identity that can decrypt
  an app's secret**, and `begin-authenticator` the only one that
  encrypts one. Whoever can run code as the first, or holds
  `cloudkms.cryptoKeyDecrypter` on `authenticator/secret` and can read the
  account store, can compute every account's codes. The secret is a
  shared one: it cannot be kept as a hash.
- **An app's secret and the digests of its recovery codes stay in the
  account's events for good**, also after the app is turned off, after
  another secret replaced one that was waiting, and after codes were
  regenerated. The state drops them: the waiting secret once it is
  confirmed, and the secret, the step and the digests when the app is
  turned off, so an app that was turned off is set up again only with a
  new secret. A secret that was begun and never confirmed stays waiting.
- **A recovery code is 128 random bits kept as a salted SHA-256 digest**,
  not a slow hash: at that length guessing is not the risk. A code of the
  app is six digits, and what bounds guessing is five wrong answers per
  challenge, behind a first proof that is itself limited; and five tries
  in 15 minutes per account at `disable-two-factor` and
  and `regenerate-recovery-codes` together, and five tries in 15 minutes per
  account in a separate bucket at `confirm-authenticator`.
- **A code of the app is good for up to 90 seconds**, from the step before
  its own to the step after, for a clock that is off by one step. Used
  once, it and every earlier step's code are refused.
- **A bcrypt hash of the code that answered a challenge is kept on the
  answer**, so that the same code sent again after a lost answer finds
  it. Six digits under bcrypt are found in a million tries by whoever
  reads the challenge store. The hash is written with the answer, before
  the code's use is written to the account, so it is of a code the
  account still takes for as long as that write is outstanding: an
  instant as a rule, and up to the rest of the code's 90 seconds when the
  account store cannot be written and the notice is still being sent
  again. Once the answer has ended, as a sign-in or as `factor-replayed`,
  the account refuses that code and every earlier one. A recovery code's
  hash there is of 128 bits.
- **An answered code is used even when the sign-in then ends in a
  refusal.** The code's use is written before what the challenge carries,
  so a recovery whose `set-password` then lost its place
  (`stale-account`), or a sign-in refused because the session has another
  account, has spent the code. With a recovery code that is one of ten
  gone.
- **A code's use is told apart from anything else that took its number
  by reading the account again.** A password replaced at that moment does
  not end the sign-in: the use is written at the next number. An answer
  ends as `factor-replayed` only when the account then refuses the code:
  it was used elsewhere, the app was turned off, or another app was set
  up in its place. The use names the app it was checked against
  (`authenticatorId`, random at each setting up), for an app's code and a
  recovery code alike, so a code proven against one app is never written
  to another. A recovery code's digest could not match another app's
  anyway, short of two 128-bit codes and salts coming out the same. That the other run of
  the same answer wrote the use is read from `factorChallenge`, which
  holds only the last challenge to use a code: if a third sign-in used a
  later code between one run's write and the other's reading, the second
  run records `factor-replayed` for an answer whose code was written, and
  whichever run's ending is stored first is what the person is answered.
  ASSUMED not to happen in practice; no test runs it.
- **A lost answer to `confirm-authenticator` loses the ten recovery
  codes.** They are answered once and kept only as digests. The app is on
  all the same, and `regenerate-recovery-codes` with a code of the app
  makes others.
- **Which second proof a sign-in asks for is read at the first proof.**
  An account that turns its app off, or sets one up, while a sign-in is
  between its two proofs is asked for what it had then: a second
  challenge for an app that is now off refuses every code, and the
  sign-in is started again.
- **Security alerts are sent asynchronously via `comms.email.send-security-alert`.**
  Password changes/recoveries, 2FA enable/disable, authenticator enrollment,
  recovery code use/regeneration, email addition, and refresh token compromise
  emit Pub/Sub events that send email alerts when the account has an email
  address. Username-only accounts without an email receive no alert.
- **`twoFactor.enabled` is a Boolean in the account store's schema**,
  the first there. That a store built from it keeps `false` is read from
  the schema's handling and not run here; the generated steps of
  `disable-two-factor` prove it at a build.

- **Replacing a password requires both an active session and the current
  password.** `set-password` acts on the account in the caller's token and
  rate-limits current-password checks to 5 tries in 15 minutes per account; a
  forgotten password is replaced through `account.recover-password`.
- **Credential changes revoke sibling sessions via `account.credentialVersion`.**
  `set-password`, `enable-two-factor`, `disable-two-factor`,
  `enable-authenticator`, and `regenerate-recovery-codes` increment a monotonic
  `credentialVersion` on `core.account` and record the acting session (if any).
  `session.terminated`, `session.refresh`, `session.change-scene`, and
  `session.access` reject any sibling session whose recorded version lags
  `account.credentialVersion`, and `updates.push` immediately closes sibling
  SSE streams. Password recovery clears the acting-session exemption so all
  pre-existing sessions are revoked.
- **A forgotten password is replaced only through the account's email.**
  `recover-password` mails a code to the address `add-email` gave the
  account. Whoever reads that mailbox can replace the password and is
  signed in, without knowing the old one.
- **An account made with a username and never given an email is lost with
  its password.** Nothing can prove who owns it once the password is
  forgotten and its sessions have ended. There is no support override.
  Asking to recover it is answered as for any username, so its owner is
  not told that no code is coming.
- **An account keeps the email it was given.** One cannot be changed or
  removed, and an account has one. An address given to an account, or
  registered as one, is never another account's. Someone who loses the
  mailbox loses recovery, and whoever is later given that mailbox can
  recover the account.
- **An account registered with an email has no username and no password**,
  and cannot be given either. An email sign-up and a username account are
  joined only by adding the email to the username account before the email
  has an account of its own.
- **Someone signed in to a username account can learn whether an address
  has an account**, since `add-email` has to refuse one that does, 409
  `email-unavailable`, where an address nobody has is mailed a code. Each
  such request is counted before it is answered: five in fifteen minutes
  by one account, and five from one address whatever the account. A
  refusal by the count says nothing of the address. Someone with many
  accounts and many addresses is held back by neither, and usernames are
  limited the same way, per address. People behind one shared address
  share its five. A rate limit at the edge is what bounds the rest. An account that has an email is told nothing of
  any other address. `session.save` and `recover-password` tell nobody.
- **An address is nobody's until its code is answered.** Two accounts can
  each be mailed a code for one address, and the first answer has it. So
  can a sign-up and an added email: the later answer is refused, and for a
  sign-up asking again signs in to the account that has it.
- **A recovery answered from a session that has a principal of its own
  replaces the password and signs nothing in.** The roles such a session
  holds are handed to an account only by `session.save`, so the person
  signs in with the username and the new password. The answer is 202 with
  no `context`.
- **The three kinds of username are answered alike by `recover-password`,
  and not in the same time.** Each reads the account and makes one bcrypt
  hash. Only an account with an email has its address decrypted, a mail's
  text encrypted and events stored with the challenge. Someone who measures
  can tell a recoverable account from the rest, which is to learn that an
  account has an email, though not which. Not measured.
- **A recovery or an added email whose code is answered after the account
  changed is refused**, `stale-account`: a password replaced, or an email
  added, since the code was sent. The person asks for a new code.
- **Anyone can learn whether a username is taken**, by trying to register
  it: the answer has to say, and asking about a taken name is not counted. A
  username is public and can't be changed, so it can be used to tell that
  two things were done by one person.
- **Taking usernames ahead of others is limited per caller, and still
  possible across callers.** A caller gets five registrations in 15
  minutes, and a session registers one
  username. Someone with many addresses is held back by neither. People
  behind one shared address share its five. Requests that reach the command
  with no caller named all share one count; the gateway names every request
  whose address it can read.
- **A username whose account setup cannot be finished stays taken.** The
  account's first event is the claim on the name. Its principal's role and
  the session's upgrade follow as steps, tried again by the request, by the
  same session asking again, and by the event's notice about 20 times before
  it is set aside in the project's dead letters, where nothing alerts anyone
  yet. Until an operator sends the notice again the name belongs to an
  account nobody can use. It must never be deleted and given to someone
  else.
- **Whoever holds the token of the session an account was registered from
  can be signed a token naming the account**, by registering the same
  username again. That is the session the account was given to, known by a
  hash kept in the account.
- **A session registers one username, and never another.** That much is
  kept whole: its claim is written in one transaction with the account, on a
  root worked out from the session's hash, and stays for good. Someone who
  wants a second username starts a new session.
- **The session's claim is not what keeps a session to one account.**
  `session.upgrade` is, see Session. The claim does something else: it
  stops a session from taking a second username at all, where the guard
  would let it be claimed and its account made before refusing to hand it
  over. A registration sent with a token from before an email sign-in is
  such a case, since the claim knows only of registrations: the username
  is claimed, its account is finished, the session keeps the account it
  had, and the request is answered 403 by `session.access`. The username
  account is whole and is signed in to with its password from a new
  session.
- **Registration counts are never removed**, nor are the counts of
  addresses asked about with `add-email`. There is one small aggregate
  per address, one per address and one per account that asked to add an
  email, and one claim per session that registered. Every counted
  request stays as an event: an address that registers without pause adds
  about 175,000 a year.
- **The hash of the session keeps its reference out of the account's state,
  its completion and its notices, and not out of the event.** Every event
  carries the context of the request that wrote it, and `register-username`
  and `claim-session` carry the session's reference there. The store is
  private, and a reference is not a token.
- **Five rules are copied between commands**, since a command's build holds
  only its own files: the shaping of a hash into a uuid root, in
  `scene.register`, `node.register`, `account.register`,
  `challenge.password`, `session.save`, `account.add-email`,
  `account.verify-authenticator` (which also counts a try as
  `account.disable-two-factor` does) and
  `account.recover-password`; the counting of a request until it is
  written or the limit is seen, in `account.register` and
  `account.add-email`; the length a password must have, in
  `account.register`, `account.set-password` and
  `account.recover-password`, with its 72 bytes also in
  `challenge.password`; the root an email's claim or account is on, worked
  out from its HMAC by the same words in `session.save` and
  `account.add-email`; and the writing of carried events as steps, with
  what makes a merge stale and how a refused session ends, in
  `challenge.answer` and `challenge.password`. `challenge.password` and
  `session.save` and `account.recover-password` also work out an account's
  root from its username as `account.register` does, by the same words. The merge itself is worked
  out in one place, `session.save`. A
  change to one copy has to be made in the others.
  Sharing them means a Toolbox package, which should come before the next
  root worked out from an identity.
- **No password is checked against known breaches**, and nothing but its
  length is asked of it, by decision.
- **An account's root is the first 128 bits of a hash of its username.** Two
  usernames with the same root would be taken for one. The chance is
  negligible and not zero.
- **An email's root is the first 128 bits of a hash of its HMAC**, as a
  username's is of the name. An email's account is found by the index on
  the HMAC and written on that root.

## Group

- **A node's key can list the members of any group that lets its network
  in** through the `group.principals` fact, if it knows the group's root.
  Projections on other networks need this to know whom to push updates to.
  A group lets in the network its founder's session came through, and any
  its admins add. Sessions are answered only for groups they are in.
- **A route weighed in a group names what the scene has to be of.** The
  node and key routes name `node`, so a role in the group of any other kind
  of thing does not count there. A gateway does not start with such a route
  that names nothing. This needs `@blossm/command-gateway` 0.0.583 or later,
  which a build takes as the newest published; an older one would ignore
  `subject`.
- **A group's admins choose which networks it lets in**, with
  `add-networks` and `remove-networks`. On a network it lets in, the group's
  roles count at that network's gateways, sessions that came through it can
  manage the members, and its nodes can list them. The network is not asked:
  what a role may do there is that network's role file, and its routes that
  weigh a group role name what the scene has to be of. An admin can't remove
  the network they are acting through, and changes are numbered, so a group
  always keeps at least one network.
- **This network always counts a group's roles at its own gateways**, listed
  or not: the roles are kept here. Listing or removing this network only
  decides whether sessions that came through it can manage the members and
  whether its nodes can list them.
- **`add-networks` must not be used before every network runs gateways that
  bind a group route to its subject** (`@blossm/command-gateway` 0.0.583 or
  later, with `subject` on each `context: group` route). An older gateway on a network a
  group lets in would count the group's roles at routes meant for another
  kind of thing.
- **A network shut out keeps its hold for up to five minutes** at its own
  gateways, where permissions are cached. The members list and member
  changes close at once.
- **A member removed while their request is in flight can get one more
  answer** from the `group.principals` fact.
- **The `group.principals` fact treats a request with no context as
  internal.** That holds while its gateway route stays protected.

- **Removing asks less of a request than adding.** `remove-principals` has no
  limit on how many it names, where `add-principals` takes 100, and
  `remove-networks` does not check that a network is a domain, where
  `add-networks` does. A long removal reads each principal in turn within one
  request.

## Principal

- **What someone holds in a group is on their principal, and the group
  keeps a record of it.** A role in a group is membership of it. A gateway
  and every fact read the principal. The group's store holds one record per
  principal it ever changed, on a root worked out from the group and the
  principal, saying what that principal is to hold and whether that has
  been written to it. Listing a group's members searches the principal
  store by the group's root, and the fact answers at most 100 at a time
  unless streamed. The whole search is held in memory first, streamed or
  not.
- **What someone may do in a scene is their role in its group**, and nothing
  else: there are no scene or node roles. Each domain built on a group says what
  the group's rungs may do in it, in its own `roles.yaml`, and the files add
  up. Any file in the roles bucket can therefore add to any role: the
  bucket is written by the build identity, which uploads a domain's role file
  when one of its gateways is deployed (see below). A person needs a
  temporary grant to write there. Gateways need `@blossm/permissions-lookup`
  0.0.183 or later; an older one keeps one file's list and drops the rest.
- **The `role` domain is used only by the framework, and has no commands.**
  A gateway asks its `permissions` fact about any role a principal holds that
  no role file names, and every gateway's build tests give their test
  principal a role by writing to its store. No role handed out today is
  missing from the role files, so no live request reaches it. It cannot be
  removed from this repository alone: on 2026-12-06 that left every gateway
  undeployable, and it was restored the same day. Removing it means changing
  the Toolbox lookup and its test tokens first.
- **A gateway learns of a changed role up to five minutes late.** Permission
  lookups are cached that long per principal and group. A demoted admin can
  still verify the node and make or revoke its keys until then. The group
  commands and `scene.delete` read the group's own list of admins and are
  not late. Someone put out of the group altogether is refused at once: see
  below.
- **Another network is told a caller's roles in one group here, if the group
  lists that network.** A gateway there asks `principal.roles` with the
  caller's own token, the answer covers the group that signed token names,
  and the gateway weighs those roles against its own role file. It is told nothing of groups that don't list it, and nothing of
  any other subject here. What a rung allows on that network is that
  network's decision: its role file is in its own bucket. Nothing yet checks
  that the group belongs to a scene of the domain the route is for; a command
  there has to check that the group in the token is its own subject's.
- **A group lists its admins as well as each admin holding the role.** The
  group's commands and `scene.delete` decide who may act from the group's
  list, which changes in order with the group, so an admin put out or
  stepped down is refused at once and two admins can't remove each other.
  The acting admin can't remove or demote themselves, so one always remains.
  Gateway permissions still come from the role on the principal.
- **One command writes who is in a group.** `group.change-principals`
  writes the record of each principal it changes and the group's whole list
  of admins in one write, each numbered, and `group.apply-principal` then
  writes each record to its principal under the record's number. The
  principal keeps the highest number it was sent for a group, so a write
  that arrives twice, late or after a later one changes nothing: a change
  sent twice, or one that crosses another, ends at the last record. Run
  under seeds in `tools/test/stress_invariants.test.mjs`. This holds only
  while nothing else writes a role in a group. The principal store drops a
  role in a group from `add-roles` and `remove-roles`, silently: a caller
  that sends one gets its other roles written and no error.
- **Two changes to one group at one moment: one answers 412.** Every change
  takes the group's next number, a member-only addition too, so of two read
  from the same state one is written and the other is sent again by its
  caller. An admin put out while their own addition is on its way gets the
  412 and is refused when they send it again. A busy group makes its admins
  repeat themselves; nothing is half written.
- **The record is written first and the principal a moment later.** The
  command writes to the principal before it answers, and the record's
  notice does the same. If both fail, the list and the record say one thing
  and the principal another until the notice is delivered or the same
  command is sent again, which finds the record unfinished and sends it. In
  that time someone removed still holds the role at a gateway, and someone
  added does not yet. Nobody outside chooses that failure.
- **A scene's founder, a key and a merging session are not asked who they
  are.** `scene.register`, `key.create`, `key.revoke` and the two sign-in
  commands call `group.change-principals` with `set` or `move`, which ask
  for no admin: each has decided already. The command is on no gateway and
  is called with this service's own identity. A new caller of `set` or
  `move` is a new way into every group.
- **Revoking a key that was promoted to admin and is the only one listed
  leaves the group with none.** Nothing then adds one.
- **The records are never removed.** One per principal that was ever in a
  group, kept when it holds nothing, and the principal keeps that group's
  last number beside it. Someone added and removed again and again makes
  one record longer, not more records.
- **The list has no size limit** and is meant to stay small.
- **A principal is named by its root alone** in the group commands. The
  service and network sent with it are not checked against anything.
- **A member search can miss someone for a moment.** `group.principals`
  searches saved snapshots, then principals with none. A principal whose
  first snapshot is saved between the two is in neither. That is in the
  framework's store.
- **A node's key is a member of its scene's group**, so it is listed among
  the members, can be put out by an admin, and stops working for the scene
  when it is.
- **A scene token stops working when its principal leaves the scene's group,
  a moment after the removal.** Every request made with a scene token asks the
  scene's `deleted` fact, which also reads the principal's roles. The removal
  writes them before it answers, so the token stops working then, or once the
  removal's notice is delivered if that write failed. The request is refused with a 401, which ends the session: the
  person starts a new one. Each such request costs one more read of the
  principal.

- **A role part must not hold a colon.** The principal store joins a role's id
  and its subject's root, domain, service and network with colons to compare
  roles, and splits the text again to store them. A colon in any part would
  store the role cut short and shifted, and could make two roles look like
  one. No part written today holds one (ids are fixed names, roots are UUIDs
  or hex), and nothing refuses one.
- **A permission's part must not hold a colon either.** The role store joins
  a permission's service, domain and privilege with colons and splits them
  again in the same way, with the same result. No command writes a role
  today, so nothing reaches it.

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

## Retries

- **Sending a command again mostly does it again.** A caller's idempotency
  value only makes the store drop an event with the same root, action and
  payload. `session.start`, `challenge.issue`, and `group.add-principals`
  when it makes a group, each make a new root, code or time on every call, so
  a caller who never got its answer and asks again starts a second session,
  is mailed a second code and counted twice, or makes a second group. The
  same holds in the system service, see its `RISKS.md`.
