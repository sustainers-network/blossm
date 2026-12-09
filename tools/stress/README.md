# Stress tools

`invariants.mjs` holds what the local races of `tools/test/` check. This page
is about `canary.mjs`: a bounded run of real requests against the deployed
development network.

## The canary

```bash
# What a run would send, with nothing sent:
yarn -s stress --dry

# A run. Both flags are needed: the network named, and where the report goes.
yarn -s stress --confirm development.blossm.network --out <directory>

# Afterwards, the owner's reading of the queues, to make the verdict:
yarn -s stress --attach <evidence.json> --report <directory>/<UTC date>-<run tag>
```

- A run goes to `development.blossm.network` and nowhere else. There is no
  flag for another network, and the runner refuses one from any caller: a
  run leaves accounts, nodes and events for good.
- `--out` is the directory the report is written under, as
  `<out>/<UTC date>-<run tag>/`. It has no default.
- `--rate` is requests offered per second, 1 by default and 20 at most. Under
  2 in 3 seconds is refused: a write would be read back too late to prove.
- `--total` is the most requests the whole run may send, 400 by default and
  5,000 at most. The load is whole rounds of the mix: 233 requests by
  default. What is left of the total, 167 by default and never under 40 nor
  under a tenth, is kept for reading again what did not show at first and
  for cleaning up.
- `--in-flight` is how many requests may wait for an answer at once, 10 by
  default and 50 at most. A request waits until its body is read whole, and
  the limit holds for every request: a turn's, a read sent again, cleanup's.

No flag raises a ceiling. One invocation ends inside 60 minutes: the load
gets 52, cleaning up at most 5, and the wait for the queues is 2.

A run needs no inbox, no credentials and no cloud access. It sends no mail:
every request is checked against a short list in `canary.mjs` before it
leaves, down to every nested key and the form of every value, and one that
is not on it stops the run. A redirect is not followed, so no request goes
on to a host that was not checked. It keeps nothing on disk but its report,
and never reads `~/.blossm-e2e`.

## What it does

It registers three accounts with a username and a password, then runs one
round of 25 journeys: 9 of a session's life, 6 password sign-ins, 5 of
reads, 4 of an owner letting a guest into a group and out again, and 1 node
registration. Last, one wrong password for each account. That is 233
requests, 35 sessions and 9 nodes. Each step is one request, and each has
one right answer: a 401 for an ended session's token is right, a 200 is not.

Requests are offered on a timetable, one every `1/rate` seconds, whether or
not the ones before were answered. Latency is counted from when a request
was due.

Every write a view is filled from is read back: each session started, each
scene registered and each scene deleted, and with them each change of a
group's members and each admin role a registration gives. A write has 30
seconds from when its answer came, and only a read that is answered inside
them proves it showed in time. A read that does not show it is sent again
when the write is twice as old, then just before the 30 seconds are up, and
last at the moment they are up: not shown to that one, it is a lost
operation. A read that shows the write but is answered after the 30
seconds proves nothing of when it showed, and fails the run as not proven.

It stops offering, waits for what is out, and cleans up, when: three answers
were 5xx, three requests had no answer or no whole body, as many requests
wait as `--in-flight` allows, a limit of the address answered (the mix is
made not to reach one), a request not on the list was about to leave, or
the load's 52 minutes are up.

Then it deletes the scenes still there and ends the sessions still held,
for at most 5 minutes. If every client gate passed, it waits two minutes
more, sending nothing, for the queues to be worked off.

## The verdict, and the owner's evidence

A run cannot pass by itself. It sees answers only, and whether accepted
work is still queued or in the dead letters is the owner's to read. So a
run whose own gates all passed is written as incomplete: `clientPassed` is
true, `incomplete` is true and `passed` is false.

The report's `evidence.from` and `evidence.to` are the window to read: from
the first request to the end of the two minutes. The owner reads every
subscription and queue at or after `evidence.to` and writes:

```json
{
  "window": { "from": "2026-12-10T10:00:00Z", "to": "2026-12-10T10:07:00Z" },
  "subscriptions": {
    "<subscription>": { "backlog": 0, "deadLetters": 0 }
  },
  "queues": {
    "<queue>": { "backlog": 0, "deadLetters": 0 }
  }
}
```

`backlog` is what is still waiting and `deadLetters` what was moved to the
dead letters in the window. The window has to cover the report's, there has
to be at least one subscription and one queue, and every count has to be 0
for the run to pass. `--attach` writes names and counts into `report.json`,
works the verdict out again and rewrites `report.md`. This shape stands
until the owner's export is built.

What the command exits with:

| Exit | Meaning |
| --- | --- |
| 0 | Passed: the client gates and the owner's evidence. Only `--attach` can exit 0, and `--dry`. |
| 1 | Failed: a gate, the runner's own lateness, or evidence that shows backlog or dead letters. |
| 2 | Refused: a flag, a ceiling, another network, or evidence that is not usable. Nothing was sent or changed. |
| 3 | Incomplete: the client gates passed and the owner's evidence is not attached yet. |

## The report

`report.json`, `report.md` made from it, and `samples.ndjson` with one line
per request: when it was due, when it was sent, when its headers and its
whole body were in, its status and how it ended.

The client gates are counts that must be 0: invariant violations, lost
accepted operations, duplicate logical effects, unauthorized successes,
unexpected 5xx, requests with no answer, limit refusals, requests refused
before sending, readbacks too late to prove, and journeys not run to their
end.

Nothing written holds an address, a token, a password or an answer's body.
People are named by the run's tag and a number.

## What a run leaves, and what it does not show

Accounts, usernames, nodes with their principals and groups, sessions and
their view rows, and every event stay for good: nothing removes them. They
are named `stress-<run tag>-`. See `services/core/RISKS.md` (Account) and
`services/system/RISKS.md` (Node).

A run uses three of the five registrations its address gets in 15 minutes.
A second run inside that time is refused its third account and stops, with
two more accounts left behind, and an e2e run of `10_username` shares the
two registrations that are left. Run after 15 minutes with no registration
from the same address.

Reading again costs requests: there are 70 readbacks, and the 167 kept back
give each two more reads. When they run out, the run fails as not proven
rather than send over its total.

Not run: a race for one username, the limits' boundaries, the authenticator
factor, and keys, DNS and connections. Not measured: bytes, and anything the
cloud alone sees. The report lists both.
