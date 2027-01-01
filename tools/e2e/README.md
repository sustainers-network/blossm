# End-to-end checks

Plays a deployed network as several people would, through its public
gateways, with real requests. Build tests run each service against stand-ins;
these run the deployed services against each other, with the real keys,
queues, database and mail. Run them after every deploy.

```bash
npm run e2e -- --email you@example.com --node-network example.com
```

- `--email` is the inbox that receives sign-in codes. Each actor signs in as
  a plus-address of it that carries the run's tag
  (`you+e2e-3fa9c1-alice@example.com`), so all codes arrive in one place and
  each run's people are new to the network. A code is asked for at the
  terminal.
- `--node-network` is a domain you can publish a DNS record under, for the
  node scenario. Without it that scenario waits.
- `--network` is the network to play, `development.blossm.network` by default.
- `--resume` goes on with the last run, with its tag and its actors as they
  were left. Use it after a step waited for something from outside the run:
  a DNS record to publish, or a code when the run was not at a terminal.
  Without it every run starts with new people.
- Name scenarios to run only those: `npm run e2e -- 1_visitor`.

## Who plays

| Scenario | Actors | What it shows |
| --- | --- | --- |
| `1_visitor` | Someone with no account | A session alone: what it is told, what it is refused, that an altered or ended token stops working, and that a refusal about one token leaves the others. Needs no email. |
| `2_member` | Alice | Signing in with a mailed code, a wrong code, a used code, her role over her own account, that a password sent with an email is refused, and that an account with no username has no password to set. |
| `3_strangers` | Alice and Bob | Neither holds, or can give themselves, anything over the other's account. |
| `4_team` | An owner and a guest, neither with an account | Sharing a scene across the session, principal, group, scene and node domains: the owner lets the guest in, makes them an admin and a member again, puts them out and deletes the scene, and at each point the other is refused what is not theirs. Needs no email. |
| `5_node` | Alice, then her node's key | A node is registered and proven through DNS, its key opens a connection, the connection publishes an update and starts a session for the node's network, that session starts another, and a revoked key stops working, for a new session from the connection or from the session it started too. This is how another network joins this one. |
| `6_admins` | A founder, a deputy and a newcomer | Who may change a group: a member cannot, an admin can, a member may leave, an admin's role counts in the group's scene, and an admin leaves or steps down only when another admin says so. Needs no email. |
| `7_scenes` | One person with two scenes | Registering a node again with the same idempotency value and getting the same node, entering one scene then the other, the token following, and a node with an unproven network being refused a key and told the DNS record it needs. Needs no email. |
| `8_networks` | A keeper, a helper and an outsider | Which networks a group lets in: an admin adds and removes them, a member and a stranger cannot, and the network an admin acts through stays. With one network deployed it shows who may change the list, not what a listed network can then do. Needs no email. |
| `9_views` | Two people with no account; an owner, a guest and an outsider | The view of one's own session: it appears soon after the session starts, each person sees only their own, and a request with no token is refused. The scenes view, shown by group: the owner sees their scene, the guest sees it only while they are in its group, the outsider never does, and no token is refused. Needs no email. |
| `10_username` | Someone with a username and a password, and someone else | Creating an account with only a username and a password and being signed in by it, getting the same account by asking again after a lost answer, the admin role over it, and being refused a second account from the same session, a taken username, one with an `@`, and a short password. Then ending the session and signing in to a new one with the username and password, getting the same again after a lost answer, a wrong password and a username nobody has being refused in the same words, a username sent with no password or with an email being refused, and replacing the password: the old one stops working and the new one signs in. An address can register five accounts in 15 minutes, so a sixth run in that time waits. Six sign-ins in a row from new sessions show that a right password is not counted against the address: it gets five wrong tries at a username in 15 minutes. The sixth pickup of one sign-in is not shown. Then, with an inbox: asking to recover the password while the account has no email and being answered as for a username nobody has, with no code that answers it; adding an email, which is the account's only once its code is answered; being refused a second address; signing in to the same account from a new session with a code mailed to that address; and recovering the password with a mailed code, answered as before the address was added, which signs the session in. Each run adds a new plus-address, since an address stays its account's for good. Two accounts answering for one address are not shown: a second username account would use a second of the address's five registrations. Runs first, since names sort as text. The steps up to the recovery need no email; the rest wait for `--email` and three codes. |

## What a run prints

Each step is marked `✓` passed, `✗` failed with what came back, or `…`
waiting with what it needs: a code, a DNS record, a limit to reset. The steps
after a wait in the same scenario are not run. Give what is waited for and
run again with `--resume` to go on with the same people. The run exits 1 if
any step failed.

Run it with `node tools/e2e/run.mjs` to leave out npm's own lines.

## What is kept between runs

A run makes its own people. It takes a new tag, shown on its first line, and
forgets the actors of the run before, so nobody it signs in was made on an
earlier day by earlier code. Each scenario signs in whoever it needs, so any
of them can be run alone.

Only `--resume` reads what the last run left: each actor's cookies and notes,
kept under `~/.blossm-e2e/<network>/`, readable only by you, with the run's
tag beside them. They are session tokens for test accounts on that network:
treat them as such. A key's secret is never kept.

The actors of each `--email` are kept apart, in a directory named by a hash
of the address, never the address. A run with no `--email` keeps its actors
in `~/.blossm-e2e/<network>/` itself.

The accounts, sessions, nodes and keys a run makes stay in the network. Each
run adds one session per actor that starts one, two sessions that the node's
connection and its visitor start, one account per actor that signs in with a mailed code, and
one key that it revokes. `10_username` also
adds one account under a new random username each run: a username can never
be used again or freed. With `--email` it also gives that account a new
plus-address, which can never be given to another account.

The node scenario registers a new node each run, since its account is new,
and a node is proven by a DNS record that names it. So each new run of
`5_node` waits for a new record under `--node-network`; publish it and run
again with `--resume`.

## Adding a scenario

A file in `scenarios/` exports one function. It gets `actor(name)`,
`step(label, fn)`, `expect(response, ...statuses)`, `check(condition, message)`,
`ask(question)` and `wait(what)`. Say in each step label what the person
experiences, so a failed line reads as what is broken for them.
