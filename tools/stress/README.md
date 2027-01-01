# Stress tools

`invariants.mjs` holds what the local races of `tools/test/` check. This page
is about `canary.mjs`: a bounded run of real requests against the deployed
development network.

## The canary

```bash
# What a run would send, with nothing sent:
npm run -s stress -- --dry

# A run. Both flags are needed: the network named, and where the report goes.
npm run -s stress -- --confirm development.blossm.network --out <directory>

# Afterwards, for the owner only: read the subscriptions and queues from
# the cloud, which writes owner-evidence.json into the run's directory.
npm run -s stress-evidence -- --report <directory>/<UTC date>-<run tag>

# Then make the verdict with it. The export prints this line whole:
npm run -s stress -- --attach <directory>/<UTC date>-<run tag>/owner-evidence.json --report <directory>/<UTC date>-<run tag>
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
the first request to the end of the two minutes.

### The export

```bash
npm run -s stress-evidence -- --report <the run's directory>
```

`evidence.mjs` is for the owner to run and nobody else, an agent included:
it runs `gcloud` as whoever is signed in. It takes that one flag. The
project and the location are read from `config.yaml`, have to be
`blossm-network-development` and `us-east1`, and no flag names others.

Before it can read anything, the account signed in to `gcloud` needs three
roles on the project, each of them read-only:

- `roles/pubsub.viewer`, to list the subscriptions;
- `roles/cloudtasks.viewer`, to list the queues;
- `roles/monitoring.viewer`, to read the metrics.

The owner's account was given the three on `blossm-network-development` on
2026-12-09.

It:

1. Reads `report.json` and refuses a report evidence cannot be for: not a
   canary's of schema 2, not of the development network, a run that failed
   or was not valid, or one that has its evidence already.
2. Lists every subscription and every queue with `gcloud pubsub
   subscriptions list` and `gcloud tasks queues list`.
3. Takes an access token from `gcloud auth print-access-token` and holds it
   in memory. It goes into the `Authorization` header of the requests to
   Cloud Monitoring and nowhere else: not onto a command line, not into a
   file, and not into anything printed.
4. Reads three metrics from Cloud Monitoring, every page of each:
   `pubsub.googleapis.com/subscription/num_undelivered_messages` and
   `cloudtasks.googleapis.com/queue/depth` for backlog, and
   `pubsub.googleapis.com/subscription/dead_letter_message_count` for what
   was forwarded to the dead letters.
5. Lists the subscriptions and queues again, and refuses if any of them or
   any dead-letter policy is not as it was.
6. Writes `owner-evidence.json` in the run's directory, whole or not at
   all, and prints the `--attach` line to run next.

These metrics are sampled once a minute and a sample can take two to four
minutes to show. So the export waits until a minute after `evidence.to`,
then asks for the backlog every 15 seconds until 6 minutes after it. The
forwards are read once, no sooner than those 6 minutes. Run long after the
run, it asks once for each.

A backlog that is not there is never written as zero. A sample that says 0
is a zero; no series, or no sample from after the drain, is not known, and
the export refuses.

A count of forwards is read differently, because Cloud Monitoring keeps no
series and no point for a count with nothing to count: a subscription that
never forwarded anything has no series at all. So for a subscription with a
dead-letter policy, the points that touch the window are summed, and a
point that is not there is nothing forwarded: no series is 0. That zero is
written only when the rest stands: 6 minutes have passed since the drain,
every page was read with no error and nothing left out, every backlog
sample is there, and the listing is the same afterwards.

A refusal is exit 2, with `owner-evidence.json` not written, and one
from before left as it was. It refuses, naming the subscription or queue
and the reading:

- a subscription or queue with no backlog sample in the minute from
  `evidence.to`, or with two series, or a series for one that was not
  listed or that is labelled as another project, place or metric;
- a count of forwards for a subscription that was not listed with a
  dead-letter policy, or in two series, or in intervals that share time;
- a subscription that failed to forward to its dead letters, since its
  count of forwards is then not all it gave up on;
- a value that is not a whole count of 0 or more;
- an answer from Cloud Monitoring that is an error, not JSON, or partial
  (`executionErrors` or `unreachable`), and pages that do not end;
- a listing that is empty, names another project or location, or holds a
  name twice; a `gcloud` that fails; no token.

When `gcloud` fails, or Cloud Monitoring refuses a request, the refusal
says which of four things it was, and repeats nothing of what either said,
since that can hold the account's address:

- permission denied, with the three roles above: `gcloud` printed
  `PERMISSION_DENIED`, or Cloud Monitoring answered 403;
- the login has expired or is missing, with `gcloud auth login` to run:
  `gcloud` asked to be signed in to again, or Cloud Monitoring answered 401;
- `gcloud` is not installed, or is not on the `PATH`;
- anything else, with the `gcloud` command to run by hand to see why. For
  the token that command ends in `> /dev/null`, so that no token is shown.

A count above zero is a reading like any other and is written. `--attach`
is what fails the run for it.

### What is written, and what it shows

```json
{
  "window": { "from": "2026-12-10T10:00:00.000Z", "to": "2026-12-10T10:07:00.000Z" },
  "subscriptions": {
    "<a subscription with a dead-letter policy>": { "backlog": 0, "deadLetters": 0 },
    "<a subscription with none>": { "backlog": 0, "deadLetters": null }
  },
  "queues": {
    "<queue>": { "backlog": 0, "deadLetters": null }
  }
}
```

- `backlog` is the first sample of what was still waiting, at or after
  `evidence.to` and no more than a minute after it. Every subscription and
  queue has one.
- `deadLetters` is a count for a subscription with a dead-letter policy:
  what it forwarded to its dead letters, summed over the whole intervals
  that touch the run's window, and 0 when Cloud Monitoring holds no such
  point.
- `deadLetters` is `null` where there are none to count: a subscription
  with no dead-letter policy, and every queue, since Cloud Tasks has no
  dead letters. `null` is never a zero and never a reading that was not
  made. `--attach` refuses a field left out, a count for a queue, and a
  `null` backlog.
- `window` is the report's, widened to the start of the first interval
  counted and to the end of the last, or to the last backlog sample read.
  `--attach` refuses one that does not cover the report's.

The run passes when every backlog is 0 and every count of dead letters is
0. The two are held apart and each has a row of its own in `report.md`,
which also says how many subscriptions and queues have no dead letters to
count: a message a subscription forwarded is also backlog of the dead
letters' own subscription, so one sum would count it twice. `--attach`
writes names and counts into `report.json`, works the verdict out again and
rewrites `report.md`.

A pass then says this and no more: after the drain no subscription and no
queue had anything waiting, and no subscription with a dead-letter policy
forwarded anything to its dead letters during the window. It does not say
that no Cloud Tasks task was given up on. A task that runs out of tries is
deleted, and no metric read here counts those. Every report says so under
what is missing. Showing it would take a place that failed tasks are sent
to, or a check of every task's outcome.

What the command exits with:

| Exit | Meaning |
| --- | --- |
| 0 | Passed: the client gates and the owner's evidence. Only `--attach` can exit 0, and `--dry`. |
| 1 | Failed: a gate, the runner's own lateness, or evidence that shows backlog or dead letters. |
| 2 | Refused: a flag, a ceiling, another network, or evidence that is not usable. Nothing was sent or changed. `stress-evidence` exits 2 for every refusal, and 0 once the evidence is written. |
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
