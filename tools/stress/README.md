# Stress tools

`invariants.mjs` holds what the local races of `tools/test/` check. This page
is about `canary.mjs`: a bounded run of real requests against a deployed
network.

## The canary

```bash
# What a run would send, with nothing sent:
yarn -s stress --dry

# A run. Both flags are needed: the network named twice, and where the
# report goes.
yarn -s stress --confirm development.blossm.network --out <directory>
```

- `--network` is the network to run against, `development.blossm.network` by
  default. `--confirm` must name the same one.
- `--out` is the directory the report is written under, as
  `<out>/<UTC date>-<run tag>/`. It has no default.
- `--rate` is requests offered per second, 1 by default and 20 at most.
- `--total` is the most requests the whole run may send, 300 by default and
  5,000 at most. A tenth of it, and never under 40, is kept for reading
  again what did not show at first and for cleaning up.
- `--in-flight` is how many requests may wait for an answer at once, 10 by
  default and 50 at most.

No flag raises a ceiling, and a run whose timetable is over 60 minutes is
refused.

A run needs no inbox, no credentials and no cloud access. It sends no mail:
every request is checked against a short list in `canary.mjs` before it
leaves, and one that is not on it stops the run. It keeps nothing on disk
but its report, and never reads `~/.blossm-e2e`.

## What it does

It registers three accounts with a username and a password, then runs
journeys in fixed shares: a session's life (35%), a password sign-in (25%),
reads (20%), an owner letting a guest into a group and out again (15%) and a
node's registration (5%). Last, one wrong password for each account. Each
step is one request, and each has one right answer: a 401 for an ended
session's token is right, a 200 is not.

Requests are offered on a timetable, one every `1/rate` seconds, whether or
not the ones before were answered. Latency is counted from when a request
was due.

A view is filled after its write. A read that does not show the write yet is
asked again at the journey's next turn, and after the load every 2 seconds,
for 30 seconds from the first read that missed it.

It stops offering, waits for what is out, and cleans up, when: three answers
were 5xx, three requests had no answer, as many requests wait as
`--in-flight` allows, a limit of the address answered (the mix is made not
to reach one), or a request not on the list was about to leave.

Then it deletes the scenes still there and ends the sessions still held.

## The report

`report.json`, `report.md` made from it, and `samples.ndjson` with one line
per request. The run exits 0 only when every gate passed and the runner
itself was on time.

The gates are counts that must be 0: invariant violations, lost accepted
operations, duplicate logical effects, unauthorized successes, unexpected
5xx, requests with no answer, limit refusals, requests refused before
sending, and journeys not run to their end.

Nothing written holds an address, a token, a password or an answer's body.
People are named by the run's tag and a number.

## What a run leaves, and what it cannot see

Accounts, usernames, nodes with their principals and groups, sessions and
their view rows, and every event stay for good: nothing removes them. They
are named `stress-<run tag>-`. See `services/core/RISKS.md` (Account) and
`services/system/RISKS.md` (Node).

A run uses three of the five registrations its address gets in 15 minutes.
A second run inside that time is refused its third account and stops, with
two more accounts left behind, and an e2e run of `10_username` shares the
two registrations that are left. Wait 15 minutes between runs.

The runner sees answers only. Queue backlog, dead letters and the cloud's
own numbers for the run's window are the owner's to export. The report
lists them as missing.
