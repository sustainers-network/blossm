# End-to-end checks

Plays a deployed network as several people would, through its public
gateways, with real requests. Build tests run each service against stand-ins;
these run the deployed services against each other, with the real keys,
queues, database and mail. Run them after every deploy.

```bash
yarn e2e --email you@example.com --node-network example.com
```

- `--email` is the inbox that receives sign-in codes. Each actor signs in as
  a plus-address of it (`you+e2e-alice@example.com`), so all codes arrive in
  one place. A code is asked for at the terminal.
- `--node-network` is a domain you can publish a DNS record under, for the
  node scenario. Without it that scenario waits.
- `--network` is the network to play, `development.blossm.network` by default.
- `--fresh` forgets every actor first, except a password an actor has set:
  the account keeps it for good, so the run has to as well.
- Name scenarios to run only those: `yarn e2e 1_visitor`.

## Who plays

| Scenario | Actors | What it shows |
| --- | --- | --- |
| `1_visitor` | Someone with no account | A session alone: what it is told, what it is refused, that an altered or ended token stops working, and that a refusal about one token leaves the others. Needs no email. |
| `2_member` | Alice | Signing in with a mailed code, a wrong code, a used code, her role over her own account, that a password sent with an email is refused, and that an account with no username has no password to set. |
| `3_strangers` | Alice and Bob | Neither holds, or can give themselves, anything over the other's account. |
| `4_team` | An owner and a guest, neither with an account | Sharing a scene across the session, principal, group, scene and node domains: the owner lets the guest in, makes them an admin and a member again, puts them out and deletes the scene, and at each point the other is refused what is not theirs. Needs no email. |
| `5_node` | Alice, then her node's key | A node is registered and proven through DNS, its key opens a connection, the connection publishes an update, and a revoked key stops working. This is how another network joins this one. |
| `6_admins` | A founder, a deputy and a newcomer | Who may change a group: a member cannot, an admin can, a member may leave, an admin's role counts in the group's scene, and an admin leaves or steps down only when another admin says so. Needs no email. |
| `7_scenes` | One person with two scenes | Registering a node again with the same idempotency value and getting the same node, entering one scene then the other, the token following, and a node with an unproven network being refused a key and told the DNS record it needs. Needs no email. |
| `8_networks` | A keeper, a helper and an outsider | Which networks a group lets in: an admin adds and removes them, a member and a stranger cannot, and the network an admin acts through stays. With one network deployed it shows who may change the list, not what a listed network can then do. Needs no email. |
| `9_views` | Two people with no account; an owner, a guest and an outsider | The view of one's own session: it appears soon after the session starts, each person sees only their own, and a request with no token is refused. The scenes view, shown by group: the owner sees their scene, the guest sees it only while they are in its group, the outsider never does, and no token is refused. Needs no email. |
| `10_username` | Someone with a username and a password, and someone else | Creating an account with only a username and a password and being signed in by it, getting the same account by asking again after a lost answer, the admin role over it, and being refused a second account from the same session, a taken username, one with an `@`, and a short password. Then ending the session and signing in to a new one with the username and password, getting the same again after a lost answer, a wrong password and a username nobody has being refused in the same words, a username sent with no password or with an email being refused, and replacing the password: the old one stops working and the new one signs in. An address can register five accounts in 15 minutes, so a sixth run in that time waits. The sixth pickup of one sign-in is not shown: an address gets five tries at a username in 15 minutes, which is also why the password a recovery sets is not then signed in with. Then, with an inbox: asking to recover the password while the account has no email and being answered as for a username nobody has, with no code that answers it; adding an email, which is the account's only once its code is answered; being refused a second address; signing in to the same account from a new session with a code mailed to that address; and recovering the password with a mailed code, answered as before the address was added, which signs the session in. Each run adds a new plus-address, since an address stays its account's for good. Two accounts answering for one address are not shown: a second username account would use a second of the address's five registrations. Runs first, since names sort as text. The steps up to the recovery need no email; the rest wait for `--email` and three codes. |

## What a run prints

Each step is marked `✓` passed, `✗` failed with what came back, or `…`
waiting with what it needs: a code, a DNS record, a limit to reset. The steps
after a wait in the same scenario are not run. The run exits 1 if any step
failed.

Run it with `node tools/e2e/run.mjs` to leave out yarn's own lines.

## What is kept between runs

Each actor's cookies and notes are kept under `~/.blossm-e2e/<network>/`,
readable only by you, so a signed-in actor needs no new code on the next run.
They are session tokens for test accounts on that network: treat them as such.
A key's secret is never kept.

An account belongs to the inbox it was made with, and keeps its password for
good. So the actors of each `--email` are kept apart, in a directory named by
a hash of the address, never the address: going to another inbox and back
finds each account's password where it was left. A run with no `--email`
keeps its actors in `~/.blossm-e2e/<network>/` itself, and `--fresh` forgets
only the actors of the address it is run with.

Actors saved before this are in `~/.blossm-e2e/<network>/` itself. A run with
`--email` no longer reads them. To keep an account's password, move its file
into the directory that a run with that account's address names in its first
line.

The accounts, sessions, nodes and keys a run makes stay in the network. Each
run adds one session per actor that starts one, and one key that it revokes.
`10_username` also adds one account under a new random username each run: a
username can never be used again or freed. With `--email` it also gives that
account a new plus-address, which can never be given to another account.

## Adding a scenario

A file in `scenarios/` exports one function. It gets `actor(name)`,
`step(label, fn)`, `expect(response, ...statuses)`, `check(condition, message)`,
`ask(question)` and `wait(what)`. Say in each step label what the person
experiences, so a failed line reads as what is broken for them.
