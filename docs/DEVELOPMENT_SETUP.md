# Development setup

This page holds what is this network's own: the choices its configuration
makes, the operator tools it adds, how another network's node is
registered with it, and the dated records of how its `development`
environment was set up. How a Blossm project is set up in general belongs
to the Toolbox, and is linked here rather than repeated.

**The operator runs every command here.** That includes `blossm deploy` and
`blossm deploy --dry-run`, which call `gcloud builds submit` themselves. Agents
prepare commands and read the returned output. They do not run gcloud, directly
or through the CLI.

## Where things are

### Toolbox-owned: the current setup method

Each link is to the Toolbox at `e3ed7628c`, the source that
`@blossm/cli` `0.0.2015`, the version `package.json` pins, was released
from. Where this page and those sections disagree about what the CLI does,
they win and this page needs correcting. When the pin moves, these links
move to the new release's source.

| What | Toolbox section |
| --- | --- |
| Initializing a core or a satellite, and what `config.yaml` and each `blossm.yaml` hold | [Setup CLI](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#setup-cli) |
| Checking a project before a procedure's first deployment: its rows, statuses and exit codes | [Setup deployment infrastructure](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#setup-deployment-infrastructure) |
| Making the APIs, registry, identities, buckets and their roles | [Setting up a project's APIs, registry, identities and buckets](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#setting-up-a-projects-apis-registry-identities-and-buckets) |
| A store's instance, database and password secret | [A store kept in PostgreSQL](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#a-store-kept-in-postgresql) |
| The DNS zone and the keys procedures sign with | [A zone and the keys procedures sign with](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#a-zone-and-the-keys-procedures-sign-with) |
| A satellite's side of attaching to a core, and the key the core gives | [A network built around another's core](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#a-network-built-around-anothers-core), [The key the core gives](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#the-key-the-core-gives) |
| An optional shared cache | [The cache, and the network services reach it over](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#the-cache-and-the-network-services-reach-it-over) |
| An optional fixed outbound address | [Fixed outbound](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#fixed-outbound) |
| What each deployment grants, by procedure kind | [Access granted by each deployment](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/packages/cli/utils/merge_cli_template/README.md#access-granted-by-each-deployment) |

### Dia-owned and current

- [This network's choices](#this-networks-choices): what `config.yaml`
  here chooses, and the resources no procedure may repurpose.
- [Checking the project](#checking-the-project): the check as this
  repository runs it.
- [Toolbox release](#toolbox-release): the pinned CLI and how to install
  it.
- [Database role](#database-role).
- [Dead letters](#dead-letters): `npm run dead-letters`.
- [Registering another network's node](#registering-another-networks-node):
  `npm run register-node` and the whole core registration sequence.
- [Signing keys](#signing-keys).
- What each procedure needs from the environment:
  [NEXT_SERVICES.md](NEXT_SERVICES.md). Real-time updates:
  [UPDATES.md](UPDATES.md). What each service leaves open: its `RISKS.md`,
  listed in the [README](../README.md#status).

### Dated records

[Historical records](#historical-records) keeps the dated record of how
`development` was set up, by hand before `blossm project setup` existed,
and of each check run and each pin. It is evidence of what was done and
seen then. It is not the current setup method, and its commands are not
a procedure to run again. [SESSION_START_DEPLOYMENT.md](SESSION_START_DEPLOYMENT.md)
is the same kind of record for the first four services.

## This network's choices

Read from this repository's files, with no read of the project:

- **One environment.** `config.yaml` has a project for `development`
  alone. There is no staging or production profile, and deploying to one
  fails.
- **Its own core.** `config.yaml` has no `core`, so the check reports none
  of a satellite's rows and reads nothing of another project, and setup
  refuses `--core-project`. Other networks attach to this one: see
  [Registering another network's node](#registering-another-networks-node).
- **No `projectSetup` block.** Neither the check nor setup needs one.
  `config.yaml` chooses no instance profile, so an instance's profile is
  compared with nothing. This repository is public: what the project is
  under and the account that pays for it are written nowhere in it, and
  are given to the check and setup from shell variables only, as under
  [Checking the project](#checking-the-project).
- **Names setup makes.** `registries`, `buildServiceAccounts`,
  `secretsBuckets` and `rolesBuckets` for `development` name what
  `blossm project setup` makes, so setup does not refuse them.
- **Zone and signing keys.** `vendors.cloud.gcp.dnsZone` is
  `blossm-development`. The keys procedures here sign or verify with are
  `access`, `challenge` and `updates`, in the ring `jwt` in `global`: see
  [Signing keys](#signing-keys).
- **Events and views in PostgreSQL.** `defaults.eventStore` and
  `defaults.viewStore` are `postgres`, with events in database `blossm` as
  `blossm_runtime` and views in `blossm_views` as `blossm_views_runtime`,
  each with its own password secret pinned to version `"1"`. Each login is
  made in SQL by a person, so the check's row for it stays `EXTERNAL`: see
  [Database role](#database-role).
- **Cache and fixed outbound off.** See [The cache](#the-cache).

Resources that no procedure here uses, and that must not be
repurposed for it:

- Secret `blossm-database` holds a JSON connection document from the earlier Go
  work. It is not a raw PostgreSQL password and cannot be bound as `PG_PASSWORD`.
- Regional key `us-east1/blossm/network-jwt` and secret `network-jwt-public-key`
  are a different contract from the global per-store blockchain keys in
  [step 6](#6-per-store-blockchain-keys) of the first service's setup.

## Checking the project

What the check reads, its statuses and its exit codes are the Toolbox's:
see [Setup deployment infrastructure](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#setup-deployment-infrastructure).
For this repository the operator runs it from the repository's root, for a
procedure and every procedure its deployment calls. It changes nothing and
reads no secret:

```bash
"$(npm root)/.bin/blossm" project check -e development \
  --for services/core/domains/session/event_store \
  --account "<OPERATOR_ACCOUNT>"
```

To have the project's parent and billing account compared as well, give
them from shell variables, so that neither is typed into the command or
kept in the shell's history. Each `read` waits for one value and shows
nothing:

```bash
IFS= read -rs PROJECT_PARENT
IFS= read -rs BILLING_ACCOUNT
"$(npm root)/.bin/blossm" project check -e development \
  --for services/core/domains/session/event_store \
  --account "<OPERATOR_ACCOUNT>" \
  --parent "$PROJECT_PARENT" --billing-account "$BILLING_ACCOUNT"
unset PROJECT_PARENT BILLING_ACCOUNT
```

`blossm project setup` takes the same flags with `--project`, and plans
unless given `--apply --adopt <project>`: see
[Setting up a project's APIs, registry, identities and buckets](https://github.com/blossm-network/toolbox/blob/31497c960c5f20c7cb81c881069630882e659abc/README.md#setting-up-a-projects-apis-registry-identities-and-buckets).
It has not been run against this project. The checks that have been run
here, and what each ended with, are under
[Project checks run here](#project-checks-run-here).

## Toolbox release

`package.json` pins `@blossm/cli` to exactly `0.0.2020`, released from
Toolbox source `31497c960c5f20c7cb81c881069630882e659abc`. Each earlier
pin, and what changed for this repository with it, is under
[Release history](#release-history).

Install from the npm registry with Node 26.15.1, which the released CLI packages
require and `package.json` `engines.node` enforces, and bundled npm 11.21.3:

```bash
node --version    # expect v26.15.1
npm --version     # expect 11.21.3
npm ci
npm ls @blossm/cli --depth=0    # expect the version package.json pins
```

Start from a checkout with no `node_modules`. The tracked `package-lock.json` is the
install authority, and `npm ci` fails instead of rewriting it.

Linking a local CLI checkout is not a substitute. The generated service declares
`@blossm/postgres-event-store` as a registry dependency, and both the Cloud Build
install step and the image build fetch it from npm.

### Procedure locks

A build installs the packages the pinned CLI names for its kind and store,
at the versions that release resolved, from a frozen lock. A `blossm.yaml`
lists only the packages it adds to those, each at an exact version, and
leaves out every package the release already names, in either section: the
build refuses one. The procedure then keeps, beside its `blossm.yaml`, the
`package-lock.json` that `blossm lock` writes. A procedure that adds no package has
no `package-lock.json` and installs from the release's. The rule is the Toolbox's,
under [Setup CLI](https://github.com/blossm-network/toolbox/blob/31497c960c5f20c7cb81c881069630882e659abc/README.md#setup-cli).

After changing a procedure's packages, and after every move of the pin,
remake its lock from the procedure's folder and commit it:

```bash
"$(npm root)/.bin/blossm" lock
"$(npm root)/.bin/blossm" lock --check    # writes nothing; fails when not current
```

`lock` reads the registry and nothing in the cloud. A deployment refuses a
procedure whose lock lacks a package of its `blossm.yaml` or an entry of
the release's lock, and names the command, before it submits anything.

An image installs the runtime packages of the release's base for the
procedure's kind and the `dependencies` of its `blossm.yaml`, and what
those ask for in turn, from the procedure's `package-lock.json` or else the
release's. Development packages are not in it. An import passes
`npm run check-wiring` when that lock reaches its package from those runtime
packages, so a release that stops asking for one is reported there.

Some commands import packages that the release names only as development
packages of a command, such as `@blossm/gcp-kms`, and so cannot declare
them. Their image still holds them, because the release's runtime packages
ask for them in turn and npm installs them at the top of `node_modules`. The
version such a command imports is the one the release's lock puts at the
top, not one this repository chose.

### The cache

Commands, facts, projections and the three kinds of gateway keep a
connection token or a principal's permissions in a cache, through
`@blossm/redis`. `config.yaml` has no
`vendors.cloud.gcp.projectSetup.<env>.serviceNetworking` block, so each
instance keeps its own cache in its own memory. No file of the 96 builds
generated with `0.0.2010` on 2026-12-15 names a `REDIS_` variable, the
`blossm-services` network or the `blossm-redis` tag. Nothing here has
been run against a real Redis.

Redis is optional, off here, and costs money for as long as it exists.
How to turn it on and off is the Toolbox README's section
["The cache, and the network services reach it over"](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#the-cache-and-the-network-services-reach-it-over),
in the documentation the links above use. A second optional switch,
`fixedEgress`, a fixed outbound address, shares that one configuration
block and is also off here: see the Toolbox README's section
["Fixed outbound"](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#fixed-outbound).

How each client package was resolved at the `0.0.2008` pin is under
[Builds resolved at the 0.0.2008 pin](#builds-resolved-at-the-002008-pin).

## Database role

The operator created role `blossm_runtime` in SQL, not with `gcloud sql users
create`. That matters: a role created through gcloud or the console joins
`cloudsqlsuperuser`, and this one has no memberships.

Evidence from the 2026-11-19 screenshots, with the operator logged in as
`blossm_runtime`:

- Every role attribute other than `LOGIN` reads false, and the role is a member
  of nothing.
- `CREATE SCHEMA`, `CREATE TABLE`, `INSERT` and `SELECT` succeeded inside a
  transaction that was then rolled back, so the check left nothing behind.

Those are the operations the service needs. At startup it runs
`CREATE SCHEMA IF NOT EXISTS core_session` and creates five tables there.

Keep the role as it is. Do not recreate or replace it, do not reset it through
gcloud or the console, and do not grant it `cloudsqlsuperuser` or any other
broad membership. Nothing on this page alters `blossm_runtime`.

## Dead letters

Which procedures are pushed notices, and so can leave dead letters, is
`subscriptions` in `tools/deploy_all.mjs`: every projection, and each
command that runs on events.

A notice that a command or a projection could not finish in about 20 tries
is moved to the
project's `event-dead-letters` subscription. It is kept there for 31 days
and then dropped. A projection's subscription has that policy from its
first deploy with `@blossm/cli` `0.0.1998`: one made by an earlier CLI
goes on sending a failing notice for as long as Pub/Sub keeps it, until
its projection is deployed again. Nothing alerts anyone that one has arrived, so the owner
looks: **after every deploy, and once a day**, until an alert does it.

```bash
# Is anything there? Exits 0 when nothing was given, 1 when something was.
npm run -s dead-letters check

# What is there: one line per notice, with its event's hash, its topic and
# the subscription it came from.
npm run -s dead-letters list

# A command's: send one event's notice again, and take its dead letter off.
npm run -s dead-letters redrive <an event's hash>

# A projection's: after replaying it, take its dead letters off.
npm run -s dead-letters replayed <the projection's subscription, as list prints it>
```

`tools/dead_letters.mjs` is for the owner to run and nobody else, an agent
included: it runs `gcloud` as whoever is signed in. The project is read
from `config.yaml`, has to be `blossm-network-development`, and no flag
names another.

- **`check`** pulls one dead letter and gives it back at once. It exits 1
  when there was one, and 2 when it could not look.
- **`list`** pulls up to 50, prints them and gives them all back. A notice
  is printed as its event's hash, its topic and the subscription it came
  from, and nothing else of it. A projection's says so, with the command
  that closes it. A dead letter that is not one this tool can close is
  printed as that, with why.

A dead letter is closed in one of two ways, by what it came from, and in no
other. There is no command that only takes one off.

**A command's is sent again.** `redrive` pulls up to 50 and gives back
every one that is not a command's of the event named. It publishes that
notice again to `<action>.<domain>.<service>`, the topic it first went to,
with the bytes it was first published with, waits for `gcloud` to say the
publish succeeded, and only then takes the dead letter off. If the publish
fails, the dead letter is given back and stays.

Before sending one again, find why it failed in the logs of the command it
came from, where each failure is logged with the event's hash, and mend
that. A notice sent again with its cause still there comes back to the
dead letters after about another 20 tries. It goes to every procedure on
that topic, which is safe: a command that has finished the work answers
without doing it again, and a projection writes nothing new.

**A projection's is replayed.** Its notice is never published again: a
view takes a row only with a later mark, so the same event's notice writes
nothing (`views/RISKS.md`). The owner does this, in this order:

1. Mend what failed, and deploy the projection if its code changed. Let
   the new revision take everything before going on.
2. Replay it, as the owner and from the projection's directory:
   `cd views/stores/<name>/projection && "$(npm root)/.bin/blossm" replay -e development`.
   The tool never starts a replay.
3. Wait for the replay to be worked off, then run
   `npm run -s dead-letters replayed <the subscription>`.
4. Look at the view, through its gateway, for the rows the dead letters
   were about. The tool cannot: see below.

`replayed` takes the dead letters from that subscription off only when it
has itself read all of this with `gcloud`, and otherwise gives them back
and says which is missing:

- the service's newest ready revision is the one serving everything;
- that revision answered a `POST /replay` with a 2xx, later than the
  moment the last of these dead letters was moved to the dead letters, in
  the service's request log;
- the projection's replay queue, its play queue and its view store's queue
  have no task in them.

What it does not read is the view. Nothing the owner's `gcloud` can reach
shows a view's rows: they are in the view store's database, behind a
gateway that answers a signed-in session of the row's groups. So a replay
whose plays were all answered and whose writes were all taken is what
`replayed` goes by, and step 4 is the owner's. A dead letter moved after
the replay was answered is not closed by it: replay again.

A command's dead letter is sent again only when all of this holds, and
any dead letter is otherwise given back and left:

- it names the subscription it came from, in the attribute
  `CloudPubSubDeadLetterSourceSubscription`, and that is one of the
  subscriptions this repository's deployments make
  (`subscriptions` in `tools/deploy_all.mjs`);
- its data is an event's notice, and the topic the notice names is the
  topic that subscription is on;
- for a command's, its data is of printable ASCII only, which is all an
  event store publishes. It is given to `gcloud` as an argument, and other
  bytes are not certain to arrive as they are.

`list` says why one is left. There is nothing more of it to look at by
hand that is safe to print: a raw pull shows ack ids and the notice's data.

### The roles it takes

The account signed in to `gcloud` needs `roles/pubsub.subscriber`, to pull
dead letters, give them back and take one off, and for `redrive` also
`roles/pubsub.publisher`, to publish a notice again. The operator's
standing roles hold neither. `check` and `list` need the first only.
`replayed` needs the first, and `roles/run.viewer`, `roles/logging.viewer`
and `roles/cloudtasks.viewer` to read the service, its request log and the
queues: add to the loops below the ones the account does not hold. The
replay itself takes what `blossm replay` takes: leave to add a task to the
projection's replay queue and to act as its runtime identity. Grant
them for as long as the work takes, wait a minute or two, and take them
away afterwards:

```bash
# Before: to look, and to send again.
for ROLE in roles/pubsub.subscriber roles/pubsub.publisher; do
  gcloud projects add-iam-policy-binding blossm-network-development \
    --member="user:$OPERATOR" --role="$ROLE" --condition=None \
    --account="$OPERATOR"
done

# Afterwards.
for ROLE in roles/pubsub.subscriber roles/pubsub.publisher; do
  gcloud projects remove-iam-policy-binding blossm-network-development \
    --member="user:$OPERATOR" --role="$ROLE" --condition=None \
    --account="$OPERATOR"
done
```

These are grants on the project, as the operator's other temporary roles
are: for that time the account can pull from any subscription and publish
to any topic of the project. A grant on the one subscription and on each
topic would be narrower, and setting one takes `roles/pubsub.admin`.

When `gcloud` fails, the tool says which of four things it was and repeats
nothing `gcloud` printed: permission denied, with the roles; a login
that has expired, with `gcloud auth login` to run; `gcloud` not installed;
or anything else, with the command to run by hand to see why. That command
is one that prints nothing it is answered (`--format=none`), only the
error.

### What it runs

These are what the tool gives `gcloud`, for the record and not for running
by hand: the first prints ack ids and each notice's data, which the tool
reads and never shows.

```text
gcloud pubsub subscriptions pull event-dead-letters --project=blossm-network-development --limit=<1 or 50> --format=json
gcloud pubsub subscriptions modify-message-ack-deadline event-dead-letters --project=blossm-network-development --ack-deadline=0 --ack-ids=<ack ids>
gcloud pubsub topics publish <action>.<domain>.<service> --project=blossm-network-development --message=<the notice>
gcloud pubsub subscriptions ack event-dead-letters --project=blossm-network-development --ack-ids=<ack ids>
# And for `replayed`, to read that a replay is done:
gcloud run services describe <the projection's service> --project=blossm-network-development --region=us-east1 --format=json
gcloud logging read --project=blossm-network-development '<requests of that service and revision: POST /replay, 2xx, after the dead letter was moved>' --freshness=31d --limit=1 --format=json
gcloud tasks list --project=blossm-network-development --queue=<each of the three queues> --location=us-east1 --limit=1 --format=json
```

The second gives dead letters back: a deadline of 0 makes Pub/Sub hand
them to the next pull at once. Not yet run against the cloud: the
commands, the attribute, what a pull prints and the fields of a request's
log entry are from Google's documentation.

## Registering another network's node

This network is a core. Another network, a satellite, attaches to it
through a node: registered here for the satellite's domain, proven through
that domain's DNS, and holding a key whose secret the satellite's services
call this network with. This section is the one home of that sequence.
The satellite's side of attaching, its build identity's read of this
network's image repository and its check's `core node key` row, is the
Toolbox's: see
[A network built around another's core](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#a-network-built-around-anothers-core)
and [The key the core gives](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#the-key-the-core-gives).

`tools/register_node.mjs` does this network's side in one run. It calls
the deployed network, so it is for the owner to run and nobody else, an
agent included. No test runs it against anything real:
`tools/test/register_node.test.mjs` answers its requests itself. Nothing
in this repository records a satellite registered with this network, so
attachment stays unproven until one is and a call it sends on reaches this
network.

Registering a node lets the satellite's sessions into no group. A group
lets a network in only when one of its admins adds it, with
[`group.add-networks`](CORE_AUTH_BEHAVIOUR.md#ccoregroupadd-networks): that
is each group's own decision, not part of attaching.

Blocks between `owner-excerpt` markers are quoted word for word by the
workspace guide. Change them here first; `npm run check-docs` keeps the
markers paired.

### Before the run

<!-- owner-excerpt:start core-registration-prerequisites -->
- The satellite's domain, in lower case. It is neither this network's
  domain nor under it.
- An email address the owner can read. A code is mailed to it and typed at
  a prompt.
- Where the secret is to be kept: an absolute path where nothing is, a
  link included, in a directory that is there, is owned by the owner, is
  not writable by the owner's group or by anyone else, and is in no
  repository, so that no directory above it holds a `.git`. A directory
  made with `mkdir -m 700` under the owner's home, outside every checkout,
  will do. The tool looks at that directory's owner and permissions
  only: above it, it looks for a `.git` and nothing else. Every directory
  above it must be one that nobody but the owner and the system can
  change, or something could be put in the file's place.
- A label for the key.
- Leave to publish one TXT record in the satellite's domain.
- A terminal. The code and the wait for DNS are read from it, and a run
  with no terminal is refused.
<!-- owner-excerpt:end core-registration-prerequisites -->

### The command

`<CORE_NETWORK>` is `development.blossm.network`, the one network
`tools/register_node.mjs` may be pointed at: it refuses any other.

<!-- owner-excerpt:start core-registration-command -->
Run from the root of this repository:

```bash
npm run -s register-node -- \
  --core-network <CORE_NETWORK> \
  --node-network <the satellite's domain, lower case> \
  --email <an address you can read> \
  --out <an absolute path of a file that is not there, in a directory of yours alone> \
  --key-name '<a label for the key>'
```

| Flag | What it takes |
| --- | --- |
| `--core-network` | `<CORE_NETWORK>`, every time: the one network the tool is pinned to |
| `--node-network` | The satellite's domain, in lower case, not this network's or under it |
| `--email` | The address the code is mailed to |
| `--out` | Where the secret is kept, as under "Before the run" |
| `--key-name` | A label for the key, not blank |
| `--scene <root>` | Optional. Carry on with the node an earlier run registered, found by its scene's root as that run printed it: see "Recovery" |
| `--no-wait` | Optional. Stop with exit 3, instead of waiting, while the DNS record is not served yet |

Only the connection proof, for a key whose secret an earlier run kept:

```bash
npm run -s register-node -- \
  --core-network <CORE_NETWORK> \
  --node-network <the satellite's domain> \
  --out <the file that run wrote> \
  --prove <the key's root>
```

`--prove` takes `--core-network`, `--node-network` and `--out` and nothing
else. A flag that is not one of these, is given twice or has no value, a
flag left out, and a value not in its form are refused with exit 2 before
anything is sent. So is an `--out` that will not do.
<!-- owner-excerpt:end core-registration-command -->

### The sequence

<!-- owner-excerpt:start core-registration-sequence -->
Each step is a request to this network's gateways, in this order:

1. **Owner authentication.** `session.start`, then `session.save` with the
   address, which mails a code. The code is typed at a prompt that does
   not show it, and is never an argument. `challenge.answer` signs the
   session in. The cookies are held in memory and are gone when the run
   ends. A sign-in is never carried over: every run signs in again with a
   new code.
2. **Network registration.** `node.register` for the satellite's domain,
   with one idempotency value made for the run and sent again unchanged,
   three times at most, while there is no answer or a server failure. It
   prints the node's root, its scene's root and the `--scene` to carry on
   with. Then `session.change-scene` into the node's scene.
3. **Domain proof.** `node.verify`. Until the domain's DNS names the node
   it prints the record to publish, which is public by its nature:

   ```text
   _blossm.<the satellite's domain>  TXT  "blossm-node=<the node's root>"
   ```

   Publish it, wait for it to be served, and press Enter to have it checked
   again, as often as it takes. With `--no-wait` the run stops there, exit
   3. Verified now or before, the answer names the network the node was
   registered for, and the run stops there, with nothing made, if that is
   not `--node-network`: this is what finds a `--scene` of another
   network's node.
4. **Node-key creation.** It looks at the directory again, since a sign-in
   and a wait for DNS have passed, makes the output file, empty, readable
   and writable by the owner alone, and refuses if anything is at that
   path. Only then `key.create`, once, with the role `NodeNetwork`. The key
   is never asked for twice.
5. **One-time credential capture.** `key.create` answers the secret this
   once, and this network keeps only its hash. The tool checks that the
   path still leads to the file it made, writes the secret to it, its
   exact bytes with no newline, and has the disk take the file and the
   directory's entry before it goes on. If the file or its directory was
   moved or replaced in the meantime, the secret is written nowhere and the
   key is named for the owner to revoke.
6. **Connection proof.** `connection.open` with the key's root and the
   secret. Only a 200 with a token for the satellite's network counts. The
   token is dropped.

It prints roots, the DNS record, the path and how far it got. It never
prints the secret, the Basic value, a token, a cookie, the code, the
address or the idempotency value, and a request that fails is named by its
status and its error's name alone. It refuses a redirect, and gives a
request 90 seconds.
<!-- owner-excerpt:end core-registration-sequence -->

### Exit codes

<!-- owner-excerpt:start core-registration-exit-codes -->
| Code | Meaning |
| --- | --- |
| 0 | Done: the key opens a connection for the satellite's network. With `--prove`, the kept key does |
| 1 | A request failed, or the run stopped part way. The line it ends with says where, and "Recovery" says what to run |
| 2 | Refused before anything was sent: a flag, or an `--out` that will not do |
| 3 | Waiting: the DNS record is not served yet, and `--no-wait` was given |
<!-- owner-excerpt:end core-registration-exit-codes -->

### Handing the key to the satellite

<!-- owner-excerpt:start core-registration-handoff -->
The key's root goes in the satellite's configuration and its secret in the
satellite's secrets, never the other way round. In the satellite's
workspace, from its root:

1. Write the key's root in `config.yaml` as `root`, under `dependencies`,
   this network's entry, `keys.<env>`, beside the `secretName` that
   `blossm init` wrote there. Both are references: the secret is never
   written in `config.yaml`.
2. Store the secret from the file, under that `secretName`, signed in as
   the satellite's operator by an application default login, as
   [Caller name secret](#caller-name-secret) explains:

   ```bash
   (
     set -eu
     SECRET_FILE=<the file>
     gcloud auth application-default login --account=<the satellite operator's account>
     test -s "$SECRET_FILE"
     if env -u GOOGLE_APPLICATION_CREDENTIALS \
       "$(npm root)/.bin/blossm" secret create <the secretName> -f "$SECRET_FILE" -e <env>; then
       rm -f "$SECRET_FILE"
     else
       echo "Not stored, or not known to be: the secret is kept in $SECRET_FILE. Store it from that file again." >&2
       exit 1
     fi
   )
   ```

   Use the file. Without `-f` or `-m` the command asks for the secret at a
   prompt that shows what is typed, and `-m` puts it on the command line.
   The block stops at the first step that fails, refuses an empty file,
   and removes the file only once the secret is stored.
3. Run the satellite's `blossm project check` again. Its `core node key`
   row is `EXTERNAL` once `config.yaml` names both the root and the
   `secretName`, and is never `READY`: the check reads neither the
   registration nor the secret.
<!-- owner-excerpt:end core-registration-handoff -->

### Revocation

<!-- owner-excerpt:start core-registration-revocation -->
A key is revoked with `key.revoke`, the `revoke` route of
`services/system/domains/key/command_gateway`, with the key's root. It is
sent from a session in the node's scene by an admin of the scene's group,
as the owner who registered the node is: `GroupAdmin` grants
`system:key:delete` (`services/system/domains/key/roles.yaml`). From the moment the revocation is stored the key
authenticates nothing, and a connection token it opened is refused on
strict routes. Asking again for a revoked key is answered 204. The
sessions its connection started are not ended, but are refused on strict
routes from their next request: see `services/system/RISKS.md`, "Key and
connection", and the `C.system.key.revoke` row of
`docs/CORE_AUTH_BEHAVIOUR.md`.

`register-node` never sends `key.revoke`, and no operator tool revokes an
existing key: an owner has no ready command for it yet.

To replace a key, make another with `--scene <the scene's root>`, which
registers nothing, hand it to the satellite as above, and only then revoke
the old one: its visitors' sessions are cut off once it is revoked, and
start again through the new key's connection.
<!-- owner-excerpt:end core-registration-revocation -->

### Recovery

<!-- owner-excerpt:start core-registration-recovery -->
| Where it stopped | What is there | What to run |
| --- | --- | --- |
| Before "Registered the node" was printed | Nothing, or a node nobody knows the root of, which does nothing | The same command again |
| After the node was registered, verified or not | The node and its scene | The same command with `--scene <the scene's root, as printed>`. It registers nothing, enters the scene and goes on from the DNS check |
| "Making the key failed", and not "The file was not removed" | No file. Perhaps a key nobody holds the secret of, which opens nothing | The same command with `--scene`. It makes another key |
| "Making the key failed" and "The file was not removed" | Something replaced the file or its directory while the key was asked for. Perhaps a key nobody holds the secret of | Use neither that path nor that directory again. Find out what replaced it, then the same command with `--scene` and an `--out` in a fresh directory of the owner's alone |
| "did not open a connection", or the run died after "Made the key" | The file with the secret, and the key | Only the proof: the `--prove` command under "The command" |
| "could not be written whole" | A key, and a file with part of its secret, or no file when nothing was written | Revoke that key, remove the file, then the same command with `--scene` |
| "moved or replaced while the key ... was made" | A key whose secret was written nowhere | Revoke that key, find out what replaced the file, then the same command with `--scene` |
| The run was killed between making the file and the key's answer | An empty file, and perhaps a key nobody holds the secret of | Remove the empty file, then the same command with `--scene` |
| The kept secret was lost, or may have been read by someone else | The key | Revoke it, then the same command with `--scene` for another, and hand that one over |

The proof reads only a plain file that is the owner's, readable and
writable by the owner alone, with one name and no link in its place, and
reads it through the one opening it checked.

The same command without `--scene` registers a second node for the same
domain, with another root and so another DNS record: a node is known by
the session that registered it, and every run is a new session. The same
`--out` is refused while its file is there: nothing is written over.

**What cannot be closed here.** `key.create` answers a secret once and
keeps only its hash. Between the moment this network stores the key and
the moment the secret is on the owner's disk, a lost answer, a crash or a
power cut leaves a key whose secret nobody holds. The tool never asks for
the key twice, so that a second key is always the owner's decision. Such a
key opens nothing, and stays until it is revoked by its root, which is
only known if the answer arrived. See `services/system/RISKS.md`, "Key and
connection".
<!-- owner-excerpt:end core-registration-recovery -->

## Signing keys

Every signing key is ML-DSA-65 (`pq-sign-ml-dsa-65`), the NIST post-quantum
signature: the `producer` key of each store, and `jwt/access`,
`jwt/challenge` and `jwt/updates`. Nothing in the code names a key version.

How a procedure declares a key, what its deployment grants for each use,
and how signers and verifiers follow a rotation or a disabled version are
the Toolbox's: see
[Access granted by each deployment](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/packages/cli/utils/merge_cli_template/README.md#access-granted-by-each-deployment).
A deployment grants the keys a procedure declares and never takes one
away, and never takes an invoker or queue grant away either. Here a grant
a procedure no longer uses is removed by hand, with a temporary
`roles/cloudkms.admin`, `roles/run.admin` or `roles/cloudtasks.admin` on
the operator. The removals made on 2026-12-08 are under
[Grants removed by hand](#grants-removed-by-hand).

Rotating, revoking and checking `jwt/access`, as the operator:

```bash
# Rotate: add a version. It takes the key's default algorithm.
gcloud kms keys versions create --key=access --keyring=jwt --location=global \
  --project=blossm-network-development --account="$OPERATOR"

# Revoke: disable a version.
gcloud kms keys versions disable 1 --key=access --keyring=jwt --location=global \
  --project=blossm-network-development --account="$OPERATOR"

# Check: the newest ENABLED PQ_SIGN_ML_DSA_65 row is the one that signs.
gcloud kms keys versions list --key=access --keyring=jwt --location=global \
  --format="table(name.basename(),state,algorithm)" \
  --project=blossm-network-development --account="$OPERATOR"
```

### Token keys

`jwt/access`, `jwt/challenge` and `jwt/updates`, in `global`, sign and
verify tokens. `blossm project setup` makes the ring and each signing key
that is missing: see
[A zone and the keys procedures sign with](https://github.com/blossm-network/toolbox/blob/d05525247d90a792c4222d1a8f7dbbe196aa4260/README.md#a-zone-and-the-keys-procedures-sign-with).
It has not been run against this project. The deployment of each
procedure that declares one grants its own access. How the three were
first made by hand is under [Token keys made by hand](#token-keys-made-by-hand).

### Authenticator secret key

The secret an account shares with its authenticator app is kept encrypted
with one key, `secret` in ring `authenticator`. The operator creates both,
once, before the first deployment of `core.account.begin-authenticator` or
`core.account.verify-authenticator`: a command's build creates no key, and
a key ring and a key cannot be deleted. `blossm project setup` makes
signing keys only, so no tool makes this one. Creating them needs
`roles/cloudkms.admin` on the project for the time it takes.

```bash
gcloud kms keyrings create authenticator --location=global \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys create secret --keyring=authenticator --location=global \
  --purpose=encryption --rotation-period=90d --next-rotation-time=+p90d \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys describe secret --keyring=authenticator --location=global \
  --project=blossm-network-development --account="$OPERATOR" \
  --format="value(name,purpose,rotationPeriod)"
```

Every flag here is one the stable `gcloud kms` track accepts, and they are
the ones a store's `private` key was made with
([step 6](#6-per-store-blockchain-keys)): `--location`,
`--keyring`, `--purpose`, `--rotation-period`, `--next-rotation-time`,
`--project`, `--account` and `--format`. No `beta` or `alpha` command is
needed. A rotation adds a version and keeps the old ones, so a secret
encrypted before it is still read.

The deployment of each command grants its own use, as for the token keys:
`begin-authenticator` may encrypt with the key and
`verify-authenticator` may decrypt with it. No other identity is given
either. The `email/address` key was made the same way, by hand, and its
creation is not written down here.

### Caller name secret

A command gateway names each request's caller with an HMAC of its address
under one secret, `caller-hmac-key`, and passes on the name and never the
address. The operator makes the secret once for each environment, before
any command gateway is built: a gateway reads it before it listens and will
not start without it.

From the repository's root. The secret is made in a file only the
operator can read, `mktemp` makes it so, and never appears in a command's
arguments or the process list. `printf '%s'`, a shell builtin, writes it
without a newline. The file is removed once the secret is stored:

```bash
(
  set -eu
  gcloud auth application-default login --account="$OPERATOR"
  SECRET_FILE="$(mktemp)"
  SECRET="$(openssl rand -hex 32)"
  printf '%s' "$SECRET" > "$SECRET_FILE"
  grep -Eqx '[0-9a-f]{64}' "$SECRET_FILE"
  if env -u GOOGLE_APPLICATION_CREDENTIALS \
    "$(npm root)/.bin/blossm" secret create caller-hmac-key -f "$SECRET_FILE" -e development; then
    rm -f "$SECRET_FILE"
  else
    echo "Not stored, or not known to be: the value is kept in $SECRET_FILE. Store it from that file again." >&2
    exit 1
  fi
)
```

The block runs in a subshell that stops at the first step that fails, in
`sh`, `bash` or `zsh`, and leaves the shell it was pasted into as it was:

- A login that is cancelled or fails ends it before anything is made, so
  an older application default login is never used. `set -u` ends it too
  when `OPERATOR` is not set.
- A random-value step that fails, even after printing a value, or
  leaves anything but 64 hex characters, ends it before the upload, so
  an empty, short or failed value is never stored. It runs on its own,
  not in a pipeline, whose status is only its last command's. Nothing was
  stored: run the block again.
- An upload that fails, or whose outcome is not known, keeps the file and
  prints its path. Store the same value again from it with the same
  `env -u GOOGLE_APPLICATION_CREDENTIALS "$(npm root)/.bin/blossm" secret create`
  line, `-f` the kept file, then remove the file. The key is made only
  once, and the upload replaces what is there.

Every other `secret create` here takes the same form, with the check that
fits its value.

`blossm secret create` signs in with application default credentials, which
are a login of their own and expire apart from `gcloud auth login`. If the
shell sets `GOOGLE_APPLICATION_CREDENTIALS` to a key file that is not there,
the command stops before it does anything; `env -u` runs it without the
variable. Both were met on development on 2026-12-08. Without the
variable the command uses the application default login, not the
`gcloud auth login` account, so `gcloud auth application-default login`
comes first: without it the command finds no credentials, and a login
left from before signs in as whoever made it.

Each command gateway's build grants its build identity and its own runtime
identity leave to read the secret, so a command gateway needs
`buildServiceAccounts.<env>` in `config.yaml` and its own
`runtimeServiceAccounts.<env>` in its `blossm.yaml`, or the CLI refuses it.
No other service is granted it.

Replacing the secret gives every caller a new name and starts every count
of requests again. Replace it only when it may have been read by someone
who should not have it.

The application keeps no address, but Google's request logs do, and they
are outside what the application controls. Cloud Run writes each request's
remote address to its request log, and a load balancer with logging on
writes it too. An operator who does not want them kept can exclude Cloud
Run request logs with a Logs Router exclusion on the `_Default` sink,
shorten the retention of the log bucket, give the log reader roles only to
those who need them, and turn logging off on the load balancer's backend
services.

## Historical records

These are the instructions written while `development` was set up,
and dated records of what was done and seen, kept as evidence. They are
not the current setup method, which is under
[Where things are](#where-things-are). An instruction here is not a record
that it was run: only a result with its own date or evidence is. Each
command names this project's resources as they were then, with service
accounts shown as named placeholders, and is not a procedure to run
again. A status here was true when it was written, and none is read
again.

### Status on 2026-11-23

**Deployed.** The session event store is live, stores
events from the session start path and creates blocks, see
[SESSION_START_DEPLOYMENT.md](SESSION_START_DEPLOYMENT.md#deployment-results).
Status lines in the tables below describe the state before the first deploy.
The sections below list what the first Blossm service needed in project
`blossm-network-development`, and the commands written for the operator
to run.

### Confirmed and outstanding

Unless a row says otherwise, Confirmed means shown in the operator's own
inventory output or screenshots of 2026-11-19. Agents have not checked any of
it live; later operator checks are dated in their rows or under
[Project checks run here](#project-checks-run-here).

| Item | State |
| --- | --- |
| Project `blossm-network-development`, number `514604832519`, billing on | Confirmed |
| Cloud SQL `blossm-pg`, PostgreSQL 17, `us-east1`, RUNNABLE | Confirmed |
| `blossm-pg` public IP `35.231.133.244`, so it is reached with no private network | Confirmed, screenshot |
| `blossm-pg` connector enforcement `REQUIRED`, SSL mode `ENCRYPTED_ONLY` | Confirmed, screenshot |
| Database `blossm` | Confirmed, screenshot |
| Role `blossm_runtime`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, no role memberships, `CONNECT` and `CREATE` on `blossm` | Confirmed, screenshot. See [Database role](#database-role). |
| Artifact Registry Docker repository `blossm` in `us-east1` | Confirmed |
| DNS zone `blossm-development` for `development.blossm.network`, DNSSEC on | Confirmed, not used by an event store |
| Cloud Run, Cloud Build, Pub/Sub, Tasks, Scheduler, KMS, Secret Manager APIs | Reported enabled |
| Cloud SQL Admin API, needed by the Cloud Run socket | Confirmed. The operator's `gcloud sql` commands succeeded, which requires it. |
| Google-managed Cloud Tasks, Cloud Scheduler and Cloud Run service agents with their default roles | Confirmed, IAM screenshot taken after the APIs were enabled |
| Service accounts `blossm-build`, `blossm-session`, `executer` | Outstanding, step 1 |
| Secret `blossm-postgres-password`, version 1, labelled `blossm-password-state=paired-v1` | Confirmed by the owner on 2026-12-14; see [Project checks run here](#project-checks-run-here) |
| Dry-run bindings for the build identity and the operator | Outstanding, steps 3 and 4 |
| Dry run passed, generated names confirmed | Outstanding, step 5 |
| Per-store KMS ring and keys | Outstanding, step 6 |
| Deployment and runtime IAM bindings | Outstanding, steps 7, 8 and 10 |
| Toolbox release with PostgreSQL support | Published and verified in the registry, see [Release history](#release-history) |
| Fresh `yarn install --frozen-lockfile` of this repository with `@blossm/cli` `0.0.2015` | Verified locally on 2026-12-21; run the install in your checkout too |

### Project checks run here

What was seen of this project and its builds while the check and setup
were added, release by release:

- The check of 2026-12-09 found this project's APIs, repository and
  number in place.
- Setup has been run only against a stand-in for `gcloud`, never against a
  real project, and so not against this one. As of 2026-12-15 no new
  project was being made for this network.
- Generated on a workstation with `0.0.2006` on 2026-12-15, the build of
  no procedure here was refused for its zone name or its `keys`.
- The two reads of a core's project and the one grant that `0.0.2007`
  added have been run only against the stand-in for `gcloud`. No two real
  projects have been tried with them.

The owner ran the check against this project on 2026-12-09, as `0.0.1999`
has it, from the Toolbox source before its release, for
`services/core/domains/session/event_store` and for
`services/core/domains/session/command_gateway`, which reaches 28
procedures. Both ended `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`, exit
3, with no row `MISSING`, `DRIFT` or `UNKNOWN`. That is the best result
these procedures can have without the two flags: the billing account, the
database login, the room left in the CPU quota, the DNS delegation and the
build identity's ownership of the verified domain were not proved by
reading, so their rows stayed `EXTERNAL` for the owner to confirm.

`0.0.2002`'s check was never run against this project. What follows for
the rows of the project itself is worked out from the functions that
decide them, unchanged from `0.0.2002` through `0.0.2008`, with no read made.
With neither flag the
parent's row is `EXTERNAL`, with
`confirm what it is under, or give --parent to have it compared`, and the
billing account's is `EXTERNAL`, with
`confirm which account pays, or give --billing-account to have it compared`.
The project's row is `READY` while the project's number is
`computeUrlIds.development`. With both flags, and the values the project
really has, the parent's and the billing account's rows are `READY`.

The owner ran `0.0.2003`'s check against this project on 2026-12-14, for
`services/core/domains/session/event_store`. It ended `NOT READY`, with
`DRIFT` on `build identity on the secrets bucket` and on
`build identity on the roles bucket`: the read a deployment had given
it. It was run with no `--account`, so `operator's roles` was
`UNKNOWN`. The operator's rows need `--account`.

The same day the check was run with `--account`, for the same procedure,
from the branch of the Toolbox source that holds the fix, before its
release as `0.0.2004`. It ended
`PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. Every row was `READY`,
the operator's five among them, except four that stayed `EXTERNAL`: the
parent, the billing account, the database login `blossm_runtime` and the
Cloud Run CPU quota.

The owner ran the check from the installed `0.0.2004` on 2026-12-14,
with `--account`, for `services/core/domains/session/event_store`. It
ended `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. Every row was
`READY` except four that stayed `EXTERNAL`: the parent, the billing
account, the database login `blossm_runtime` and the Cloud Run CPU quota.

The same day the check was run under `0.0.2005`'s rules, from the branch
of the Toolbox source that holds them, before its release. It first ended
`NOT READY` with exactly one `DRIFT`, on
`password secret blossm-postgres-password, version 1`: the secret was
made by hand and had no `blossm-password-state` label. The secret was
then labelled `blossm-password-state=paired-v1` by hand. The pairing was
shown by the deployed services, which connect with version 1. The label
needed a temporary `roles/secretmanager.admin` on the operator, removed
straight afterwards.

The check then ended `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. The
instance `blossm-pg` was `READY` as it is: PostgreSQL 17, Enterprise,
`db-f1-micro`, zonal, 10 GB SSD, backups and point-in-time recovery on,
deletion protection on, connector enforcement required, encrypted
connections only and no authorized networks. The new row
`operator reads the database and its secrets` was `READY`.

On 2026-12-15 the check was run with `--account` from the Toolbox checkout
at release commit `e4b633171` for `0.0.2005`, not from the package installed
here, for one procedure of each kind that reads something the event store's
check does not:

| Procedure | Result |
| --- | --- |
| `services/core/domains/session/command_gateway` | `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. `EXTERNAL`: parent, billing account, DNS delegation, domain verification, database login `blossm_runtime`, Cloud Run CPU quota |
| `services/comms/domains/email/commands/send-auth-code` | `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN` |
| `facts/public_key` | `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN` |
| `views/stores/sessions/view_store` | First `NOT READY` with one `DRIFT`, on `password secret blossm-views-postgres-password, version 1`: made by hand, it had no label. After the label, `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN` |
| `views/stores/sessions/projection` | First `NOT READY` with the same `DRIFT` and one `UNKNOWN`, `subnet updates-push`, which the operator could not read. After the label and the role below, `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. `EXTERNAL`: parent, billing account, database logins `blossm_runtime` and `blossm_views_runtime`, Cloud Run CPU quota |

The views secret was labelled `blossm-password-state=paired-v1` by hand that
day, the pairing shown by the deployed view stores, which connect with
version 1. As before, the label needed a temporary
`roles/secretmanager.admin` on the operator, removed straight afterwards.
The operator now holds `roles/compute.networkViewer` as a standing
read-only role, so that the check can read the subnet of a procedure that
declares `vpcEgress`.

The owner ran the check from the package installed here at `0.0.2005` on
2026-12-15, with `--account`, for `views/stores/sessions/projection`. It
ended `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`. The rows that stayed
`EXTERNAL` were the parent, the billing account, both database logins and
the Cloud Run CPU quota.

The same day, before `0.0.2006` was released, the owner ran the check
under its rules, from the Toolbox branch at commit `664c3a997` and not
from a package installed here, for
`services/core/domains/session/command_gateway` and for
`facts/public_key`. That commit and the release commit `6d147ea78`
differ only in the version numbers the six released packages carry in
their `package.json` files. Both checks ended
`PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`, with no row `MISSING`,
`DRIFT` or `UNKNOWN`. The rows for the zone, the build identity's role on
it, the key ring and the key read `READY`. The rows that stayed
`EXTERNAL` were, for the gateway, the parent, the billing account, DNS
delegation, domain verification, the database login and the Cloud Run CPU
quota, and for the fact, the parent, the billing account and the Cloud
Run CPU quota.

Later the same day, before `0.0.2007` was released, the owner ran the
check under its rules, from the Toolbox branch at commit `634ddd08c` and
not from a package installed here, for
`services/core/domains/session/command_gateway`. That commit and the
release commit `417a99c2b` differ only in the `package.json` files of
the six released packages, by their version numbers and the time limit
the CLI's own tests are run with, and in one of the CLI's test files. The
check ended `PROJECT READY; EXTERNAL CONFIRMATIONS REMAIN`, with no row
that the check of the same gateway under `0.0.2006`'s rules did not
have, and with the same six rows `EXTERNAL`.

No check has been run from the package installed here at `0.0.2006`,
`0.0.2007`, `0.0.2008`, `0.0.2009`, `0.0.2010`, `0.0.2011`, `0.0.2012`, `0.0.2013`, `0.0.2014` or `0.0.2015`. Setup has not been run against this project. Its commands
that make a zone, a key ring and a signing key, and the one that sets the
zone's policy, have been run only against the stand-in for `gcloud`.

### Release history

The first Toolbox release with PostgreSQL support: Toolbox PRs 157 to 164
and release PR 165 are merged, and all 29 npm packages of that release were
verified in the registry against release source
`bdb8a728dbf7735097817eaad9f20c3207ae1f8d`. It included `@blossm/cli`
`0.0.1959` and `@blossm/postgres-event-store` `0.0.2`.

`package.json` pins `@blossm/cli` to an exact version: `0.0.2020` on
2027-01-01, after `0.0.2019` and `0.0.2018` on 2027-01-01, after `0.0.2017` on 2026-12-31, after `0.0.2016` on
2026-12-23, after `0.0.2015` on 2026-12-21, `0.0.2014`, `0.0.2013` and `0.0.2012` on 2026-12-17, `0.0.2011` on 2026-12-16, `0.0.2010`, `0.0.2009`, `0.0.2008`, `0.0.2007` and
`0.0.2006` on 2026-12-15 and `0.0.2000`, `0.0.2002`, `0.0.2003`, `0.0.2004` and
`0.0.2005` on 2026-12-14. `0.0.2010` adds a second optional switch, a
fixed outbound address, off here, see [The cache](#the-cache). It was
released with new versions of the CLI's own packages only, none that
services run with.

`0.0.2020` was released from Toolbox PRs 289 and 290 (`31497c960c5f20c7cb81c881069630882e659abc`),
updating `@blossm/postgres-event-store-storage` (`0.0.7`), `@blossm/postgres-event-store` (`0.0.18`),
and `@blossm/postgres-view-store` (`0.0.10`) to upgrade pre-Part-2 PostgreSQL `snapshots`,
`events`, and `view_marks` tables in place on startup without losing rows or watermarks.
Procedure `package-lock.json` files were relocked and verified offline.

`0.0.2019` was released from Toolbox PR 288 (`4ee3ab812be76596e4cb67b5bdd3aa6517bfab61`),
fixing the generated event-store base integration suite to take its
`stream-aggregates?timestamp` cutoff after event 0's server-authoritative
`committed` timestamp and to skip nested `Object` schema fields (such as
`claims.aud`). Only `@blossm/cli` changed; all 30 procedure lockfiles remained
identical.

`0.0.2018` was released from Toolbox PRs 286 and 287 (`6a8e9e3ae9c7a5c911e3fe50f28ec77ce43d2be2`),
migrating all 183 packages, generated builds, Dockerfiles, and release locks from
Node `24.22.1` and Yarn Classic `1.22.22` to Node `26.15.1` LTS and bundled
`npm 11.21.3` (`package-lock.json` lockfileVersion 3), and pruning cold Arborist
`extraneous` entries from generated release locks. This repository's root
lockfile, CI, tools, exact `@blossm/*` pins in `blossm.yaml` files, and all 30
procedure lockfiles were migrated to `package-lock.json` and verified offline.
No gcloud command ran, and nothing was deployed for the pin.

`0.0.2016` was released from Toolbox PRs 283 and 284 (`d05525247d90a792c4222d1a8f7dbbe196aa4260`)
with 96 updated packages covering Part 1 hardening (HTTP security headers,
`REPEATABLE READ` `findAndCount`, stream backpressure/abort, bcrypt cost 12,
ERC-2771 guards) and Part 2 platform upgrades (RFC 7519 JWT and AKP JWKS,
Bearer/refresh split, RFC 8693 delegation, event store operational snapshots
and upcasters, normalized `view_marks`, keyset cursors, `pgvector` hybrid
search, chunked projection replay, native Cloud Run SSE over PG LISTEN/Redis,
per-env `dnsZones`, lean Cloud SQL defaults, OpenAPI/AsyncAPI/MCP specs,
streaming POST SSE, and durable `step.memoize`/`step.waitFor`). Exact
`@blossm/gcp-kms`, `@blossm/command-post`, `@blossm/jwt`,
`@blossm/postgres-database`, and `@blossm/redis` pins in `blossm.yaml` files
and all procedure `yarn.lock` files were updated to match, alongside the
cost-12 `dummy` hash in `challenge/commands/password`. No gcloud command ran,
and nothing was deployed for the pin.

`0.0.2015` was released from Toolbox PR 282 (`e3ed7628c1756597389ee6132766c00f5134248e`)
with 100 updated packages across the CLI, gateways, auth/KMS/JWT, runtime
containers, and PostgreSQL/MongoDB stores. Its release locks and base
manifests were regenerated, and the exact `@blossm/gcp-kms`,
`@blossm/command-post` and `@blossm/jwt` pins in in-scope `blossm.yaml`
files and all 27 procedure `yarn.lock` files were updated to match. On
2026-12-21, on a workstation, `blossm lock --check` reported each of the
27 procedure locks up to date, and all repository checks and tests passed.
No gcloud command ran, `0.0.2015` has built no procedure of this repository
in the cloud, and nothing was deployed for the pin.

`0.0.2014` was released with new versions of the CLI's own packages
only: `@blossm/deploy-cli-template` `0.0.730`,
`@blossm/execute-cli-template` `0.0.97`, `@blossm/init-cli-template`
`0.0.54`, `@blossm/merge-cli-template` `0.0.693` and
`@blossm/normalize-cli` `0.0.26`. Its release locks and base manifests
are those of `0.0.2012`. It removes the `-s`/`--skip-prompts` flag,
which nothing here passes, corrects template comments, and refuses at
build time a gateway route that sets `privileges` or `permissions`
without strict protection. Every gateway here passes that rule: the
routes with `protection: context` or `none` set neither. The comments
`views/stores/sessions/view_store` copied from the view store templates
were aligned. On 2026-12-17, on a workstation, `blossm lock --check`
reported each of the 27 procedure locks up to date, and `blossm test`
passed for the same 80 procedures, the 19 gateways among them. No gcloud
command ran, `0.0.2014` has built no procedure of this repository in
the cloud, and nothing was deployed for the pin.

`0.0.2013` was released with new versions of the CLI's own packages
only: `@blossm/cli-root-dir` `0.0.19`, `@blossm/deploy-cli-template`
`0.0.729`, `@blossm/execute-cli-template` `0.0.96`,
`@blossm/gcp-project-contract` `0.0.13`, `@blossm/init-cli-template`
`0.0.53`, `@blossm/merge-cli-template` `0.0.692`, `@blossm/normalize-cli`
`0.0.25`, `@blossm/robo-say` `0.0.13` and `@blossm/test-cli-template`
`0.0.26`. Its release locks and the base manifest of every kind are
those of `0.0.2012`. The CLI names its own commands as
`"$(yarn --silent bin blossm)"`, and some comments of the templates
`blossm init` writes changed; the two that `views/view_gateway` and
`views/stores/sessions/projection` carry in their `blossm.yaml` were
aligned. On 2026-12-17, on a workstation, `blossm lock` wrote nothing
and `blossm lock --check` reported each of the 27 procedure locks up to
date, and `blossm test` passed for the same 80 procedures as at
`0.0.2012`. No gcloud command ran, `0.0.2013` has built no procedure of
this repository in the cloud, and nothing was deployed for the pin.

`0.0.2012` installs every build from a frozen lock: generated manifests
name exact versions, and the release carries a Yarn lock for each kind
and store. A `blossm.yaml` may no longer name a package the release
names, and lists the rest at exact versions, as
[Procedure locks](#procedure-locks) says. For the pin, the 49
`blossm.yaml` files that named packages, outside `services/wallet`,
`services/jb`, `services/shop` and the SMS command, dropped every
package the release names and pinned the rest: to the version the
release's lock holds where it holds one, otherwise to the highest
published version in the range written before. 27 of them still add a
package and hold the `yarn.lock` that `blossm lock` wrote; the other 22
install from the release's lock. On 2026-12-17, on a workstation,
`blossm lock --check` reported each of the 27 up to date, and
`blossm test` passed for each of the 80 procedures outside those three
services and the SMS command. No gcloud command ran, `0.0.2012` has
built no procedure of this repository in the cloud, and nothing was
deployed for the pin. The procedures left out still name ranges,
which a build now refuses: `services/wallet/domains/eth_address/commands/transact`
also needs `@blossm/relayr`, which the registry does not hold.

`0.0.2011` was released with new versions of the CLI's own packages
only: `@blossm/deploy-cli-template` `0.0.727`,
`@blossm/execute-cli-template` `0.0.94` and `@blossm/merge-cli-template`
`0.0.690`. Its Toolbox README says which keys a deployment makes and
which the operator makes, and runs the CLI as
`"$(yarn --silent bin blossm)"`. Generated on a workstation on
2026-12-16, with `0.0.2010` from this repository before the pin and with
`0.0.2011` from it after, the builds of every procedure here held 2290
files each and differed only in the `package.json` and `base_config.json`
of the 18 command and fact gateways, 17 of them among the 82 that
`deploy-all` deploys: each gateway's build tests now ask for `sinon`, and
the command gateways also `sinon-chai`, as development dependencies. No
runtime dependency and no `build.yaml` changed. `0.0.2011` has built no
procedure of this repository in the cloud, and nothing was deployed for
the pin.

Generated on a workstation on 2026-12-15, with `0.0.2009` from this
repository before the pin and with `0.0.2010` from it after, the builds
of every procedure here, the 82 that `deploy-all` deploys and the 14 it
leaves out, are the same file for file, 2290 files in each. That is all
that is proven: `0.0.2010` has built no procedure of this repository in
the cloud, no check has been run from the package installed here at
`0.0.2010`, `blossm project setup` has been run against no real project,
and nothing was deployed for the pin.

`0.0.2009` added an optional shared cache in Redis, off here. It refused
`vendors.cloud.gcp.vpcConnectors`
in `config.yaml`, so the entry that said there is none was removed, it
refused two procedures that name the same runtime identity, and
`blossm deploy` gained `--account`. It was released with new versions of
the packages services run with, among them `@blossm/redis` `0.0.19`,
`@blossm/connection-token` `0.0.248`, `@blossm/node-external-token`
`0.0.214` and `@blossm/permissions-lookup` `0.0.190`.

Generated on a workstation on 2026-12-15, with `0.0.2008` from this
repository before that pin and with `0.0.2009` from it after, the builds
of every procedure here, the 82 that `deploy-all` deploys and the 14 it
leaves out, held 2290 files each and differed only in the deploy step of
each `build.yaml`: all 96 drop `--clear-vpc-connector`, the 19 stores
bind their database password with `--update-secrets` instead of
`--set-secrets`, and `services/system/domains/updates/commands/push`,
the one procedure with a network of its own, gains
`--clear-network-tags`. This compares the flags the builds emit, not the
services running now. At its next deploy with `0.0.2009` or
`0.0.2010`, which generate the same builds:

- each of the 19 stores updates its database password binding and keeps
  any other secret bound to it, but a binding an earlier deploy removed
  is not restored;
- every service but the updates push procedure, the stores included,
  still clears Direct VPC settings but no longer clears a connector, so a connector still attached stays attached, and
  one already removed is harmless;
- the updates push procedure keeps its configured network, but its
  existing network tags are cleared, which can change what a firewall
  rule on tags lets it reach, and a connector still attached there has
  to be moved off by hand.

`0.0.2009` built no procedure of this repository in the cloud.

`0.0.2008` left `blossm project check` and `blossm project setup` as
`0.0.2007` had them, and was released with `@blossm/redis` `0.0.18`,
`@blossm/connection-token` `0.0.247`, `@blossm/node-external-token`
`0.0.213` and `@blossm/permissions-lookup` `0.0.189`. Generated on a
workstation with `0.0.2007` and with `0.0.2008`, the build of every
procedure here was the same file for file. `0.0.2008` built no procedure
of this repository in the cloud.

`0.0.2007` had `blossm project check` read, for a network built around
another network's core, what its build identity holds on the core's image
repository, and let `blossm project setup` give it that one role.
Generated on a workstation with `0.0.2006` and with `0.0.2007`, the
build of every procedure here was the same file for file. `0.0.2007`
built no procedure of this repository in the cloud. Its check was run
against this project only from the Toolbox branch before its release,
with the result under [Project checks run here](#project-checks-run-here).

`0.0.2006` had `blossm project setup` make the DNS zone the gateways
are served from and the key rings and keys procedures sign with, and give
the build identity its role on the zone, and had `blossm project check`
read the same rows by the same rules. Generated on a workstation with
`0.0.2005` and with `0.0.2006`, the build of every procedure here was
the same file for file. `0.0.2006` built no procedure of this repository
in the cloud. Its check was run against this project only from the
Toolbox branch before its release, with the result under
[Project checks run here](#project-checks-run-here).

`0.0.2005` had `blossm project setup` make what a store kept in
PostgreSQL needs, and had `blossm project check` read the same rows by
the same rules. Generated on a workstation with `0.0.2004` and with
`0.0.2005`, the build of every procedure here was the same file for
file. `0.0.2005` built no procedure of this repository in the cloud. Its
check was run against this project from its release source and once from
the package installed here, with the results under
[Project checks run here](#project-checks-run-here).

`0.0.2004` had `blossm project check` and `blossm project setup` let
stand the read of the secrets and roles buckets that a deployment gives
the build identity. Generated on a workstation with `0.0.2003` and with
`0.0.2004`, the build of every procedure here was the same file for
file. `0.0.2004` built no procedure of this repository in the cloud. Its
check was run against this project once, with the result under
[Project checks run here](#project-checks-run-here).

`0.0.2003` had `blossm project setup` also make a project's identities,
buckets and secrets key ring and give their standing roles, and had
`blossm project check` read the same rows by the same rules. Generated on
a workstation with `0.0.2002` and with `0.0.2003`, the build of every
procedure here was the same file for file. `0.0.2003` built no procedure
of this repository in the cloud. Its check was run against this project
once, with the result under
[Project checks run here](#project-checks-run-here).

`0.0.2002` added `blossm project setup` and changed what
`blossm project check` says of the project itself. `0.0.2001`, which read
a project's parent and billing account from `config.yaml`, was superseded
the day it was published and was never pinned here. Generated on a
workstation with `0.0.2000` and with `0.0.2002`, the build of every
procedure here was the same file for file. `0.0.2002` built no procedure
of this repository in the cloud, and its check was never run against this
project.

`0.0.2000` has one deployment profile and no default to stand in for a
part left out. The generator refuses a deployment when `config.yaml` has no
Artifact Registry path in `registries.<env>`, no `buildServiceAccounts.<env>`
or no `vpcConnectors.<env>`, where `null` says there is none, and when the
procedure's own `blossm.yaml` has no `runtimeServiceAccounts.<env>`. It
refuses a `vendors.cloud.gcp.runtimeServiceAccounts` in `config.yaml`. A
runtime identity is a service account that was made,
`<name>@<project>.iam.gserviceaccount.com` with a name of 6 to 30
characters that starts with a letter: a project's default accounts are
refused. `blossm <procedure> execute` and `blossm project check` follow
the same rules. `blossm <procedure> init` writes the new procedure a
runtime identity of its own, and `blossm init <folder>` writes this
profile for a new network, a core or a satellite, in place of the old
template.

This repository already met those rules, so nothing changed for it.
Generated on a workstation with `0.0.1999` and with `0.0.2000`, the build
of every procedure here was the same file for file. That is all that was
proven: `0.0.2000` built no procedure of this repository in the cloud,
`blossm init` has been run only on a workstation with stand-in names, and
nothing it writes has been deployed to a real project.

`0.0.1999` adds `blossm project check`, see
[Project checks run here](#project-checks-run-here), and changes one thing for a
gateway of another network: a route it only passes on to its core, kept by
a key other than `access` and with protection `none` or `context`, such as
`challenge.answer`, has its token sent on as it came instead of checked
against a key that network does not have, which could fail the request
with a 500. That is fixed in `0.0.1999` and has been run against no real
second network. Nothing changed for this network, the core, and the builds
`0.0.1999` generates for it are the same as with `0.0.1998`.
`0.0.1998` is the first whose strict routes check the key a session
comes from, whose routes that ask for no token fail when a token cannot be
checked, whose projection subscriptions have the dead-letter policy and
whose queues all have one retry and logging policy: each holds for a
service only once that service is deployed with it. `0.0.1993` makes a command gateway's build test wait until the
gateway listens: with `0.0.1992` the `system.connection` gateway's build was
refused a connection twice. Do not deploy with an earlier CLI than `0.0.1992`: from it on a
command gateway names each caller with a keyed hash of its address, commands
are handed that name as `callerHmac` where they were handed `ip`, and stores
keep no address: one sent by an earlier gateway is dropped, and a name that
is not 64 lowercase hex characters is refused. A command built by this CLI
behind a gateway built by an earlier one is handed no caller at all, so
every request shares one count until the gateway is deployed too: deploy
stores, commands and gateways in one run. Before any command gateway is built, make the
[caller name secret](#caller-name-secret). Versions before `0.0.1959`
generate MongoDB event stores only and ignore the fields this profile depends
on: `defaults.eventStore: postgres`,
`vendors.eventStore.postgres`, `environmentPrefixes`, `registries`,
`buildServiceAccounts`, `runtimeServiceAccounts`, `ingress`,
`maxInstances` and `minInstances`.

A fresh registry installation and frozen-lockfile check passed on 2026-11-20
with lifecycle scripts disabled. The installed generator assembled the unchanged
session procedure; its independently registry-installed service passed the
handler fixture suite and all eight HTTP integration checks against disposable
PostgreSQL 17.12. No workspace package links or local tarball overrides were used.
The container build and live GCP behavior remain unverified until the steps below run.

### Builds resolved at the 0.0.2008 pin

Which version of the cache client and the packages around it a procedure
runs is decided when it is built, not by the CLI pin. A generated `package.json` asks for
`@blossm/node-external-token` and `@blossm/permissions-lookup` as `*`,
a generated build holds no lockfile, and each build runs `yarn install`.
On 2026-12-15, at the `0.0.2008` pin, the generated `package.json` of one
procedure of each kind, alone in an empty directory, was resolved against the registry
into a lockfile with `npm install --package-lock-only`, installing
nothing:

| Kind | Procedure | Versions resolved |
| --- | --- | --- |
| command | `services/comms/domains/email/commands/send-auth-code` | node-external-token `0.0.213`, connection-token `0.0.247`, redis `0.0.18` |
| fact | `facts/public_key` | the same three |
| projection | `views/stores/scenes/projection` | the same three |
| command gateway | `services/core/domains/account/command_gateway` | the same three and permissions-lookup `0.0.189` |
| fact gateway | `fact_gateway` | the same four |
| view gateway | `views/root_view_gateway` | the same four |
| event store | `services/comms/domains/email/event_store` | none of the four |
| view store | `views/stores/scenes/view_store` | none of the four |

Each lockfile held one version of each package it held. A build does
this with `yarn install`, which was not what was run.

77 of the 96 generated `package.json` files ask for
`@blossm/node-external-token`: every command, fact, projection and
gateway, and no event store or view store. 69 of the 77 are among the 82
that `deploy-all` deploys. From the resolutions above, each of them is
expected to take the newest client the next time it is built. That is not
verified: no build has been run, and what `yarn install` resolves in one
has not been seen. None has been built again or redeployed, so every
deployed procedure that uses the client still runs the one it was last
built with, not the newest.

That was so up to `0.0.2011`. From `0.0.2012` the CLI pin decides it: a
build installs, from a frozen lock, the versions that release resolved,
and never resolves anything itself. See
[Procedure locks](#procedure-locks).

### The first service, set up by hand

These are the instructions written for setting up the first service by
hand, from 2026-11-19, before `blossm project setup` made the identities,
buckets, key ring and their roles. Which of them were run, and when, is
said only where a row or a result is dated. Scope was one service,
`services/core/domains/session/event_store`, built by the Toolbox
library's event-store generator with the PostgreSQL adapter. Everything
else is listed under [Not covered](#not-covered).

#### Generated names

These are produced by the companion generator for this profile. The service name
was computed offline from its naming helpers. Confirm it against the generated
`build.yaml` in the dry run of step 5 before creating the KMS ring in step 6,
which is permanent. The dry run needs neither the ring nor any other resource
named here, so nothing has to be confirmed before it can run.

| Resource | Name |
| --- | --- |
| Cloud Run service | `us-east1-event-store-core-session-623237703` |
| Expected URL and token audience | `https://us-east1-event-store-core-session-623237703-514604832519.us-east1.run.app` |
| Image | `us-east1-docker.pkg.dev/blossm-network-development/blossm/event-store.core.session` |
| PostgreSQL schema inside `blossm` | `core_session` |
| KMS ring, location `global` | `us-east1-event-store-core-session-623237703-blockchain` with keys `private` and `producer` |
| Task queues, `us-east1` | `event-store-core-session`, `event-store-core-session-create-block` |
| Pub/Sub topics | `start.session.core`, `save.session.core`, `upgrade.session.core`, `change-scene.session.core`, `terminate.session.core` |
| Scheduler jobs, `us-east1` | `event-store-core-session-create-block` at `0 5 * * *`, `event-store-core-session-check-in` hourly |

#### Identities

Four identities, each with one job. None receives Owner or Editor.

| Identity | Job | Must not have |
| --- | --- | --- |
| Operator, a human account | Runs this guide and submits builds | Standing Owner or Editor |
| `blossm-build` | Runs the build: tests, pushes the image, deploys, reconciles queues, topics and jobs | The database password, Cloud SQL access, or key-use grants beyond those generated for integration tests. Builds grant this identity the declared key uses needed by their integration compose; command-gateway builds also grant decrypt on `secrets-bucket/caller-hmac-key`. See [what a service needs](NEXT_SERVICES.md) and [the session deployment](SESSION_START_DEPLOYMENT.md). |
| `blossm-session` | Runs the service: connects to PostgreSQL, publishes events, signs and encrypts blocks, enqueues block continuation | Any deploy or resource-admin role |
| `executer` | The OIDC identity Cloud Tasks and Cloud Scheduler present when calling the service. The name is fixed in the generator. | Anything except invoking the service |

The service is deployed with `--no-allow-unauthenticated`. Ingress `all` makes it
reachable with no private network, not public. Never bind `allUsers` or
`allAuthenticatedUsers`.

Enabling the APIs created Google-managed service agents with their own project
bindings, including the Cloud Tasks and Cloud Scheduler agents that mint the
`executer` tokens, and the Cloud Run agent that pulls the image. The IAM
screenshot taken after the APIs were enabled shows all three with their default
roles. Leave those bindings in place.

Google's own guidance for the three patterns used below:

- Cloud Run to Cloud SQL, the socket and the `cloudsql.client` role:
  <https://docs.cloud.google.com/sql/docs/postgres/connect-run>
- A user-specified build service account, its roles and logging:
  <https://docs.cloud.google.com/build/docs/securing-builds/configure-user-specified-service-accounts>
- Scheduler and Tasks calling an authenticated HTTP target with an OIDC token:
  <https://docs.cloud.google.com/scheduler/docs/http-target-auth>

Where this guide and those pages disagree, the pages win and the guide needs
correcting.

#### Operator permissions

The operator needs these only while running the matching step. Grant and remove
them through the organization-level path already in use. Do not restore Owner.

| Step | Narrowest predefined role |
| --- | --- |
| 1 | `roles/iam.serviceAccountAdmin` |
| 2 | `roles/secretmanager.admin` |
| 3 | `roles/storage.admin`, `roles/resourcemanager.projectIamAdmin` |
| 4 | `roles/resourcemanager.projectIamAdmin`, `roles/iam.serviceAccountAdmin`, `roles/storage.admin` |
| 5 and 9 | The operator bindings from step 4 |
| 6 | `roles/cloudkms.admin` |
| 7, 8 and 10 | `roles/resourcemanager.projectIamAdmin`, plus the admin role of each resource receiving a binding |

No step needs a Cloud SQL role. The database and its role already exist.

##### What the operator keeps

After setup the operator holds only what `blossm deploy` and
`blossm secret create` use, as left on 2026-12-04:

| Role | On | Used for |
| --- | --- | --- |
| `roles/iam.serviceAccountAdmin`, `roles/iam.serviceAccountUser` | Project | The first deploy of a service creates its identity, and every build runs as the build identity |
| `roles/cloudbuild.builds.editor`, `roles/serviceusage.serviceUsageConsumer` | Project | Submitting a build |
| `roles/storage.objectAdmin` | The `_cloudbuild` and `-secrets` buckets | Uploading a build's source, and a stored secret |
| `roles/cloudkms.admin`, `roles/cloudkms.cryptoKeyEncrypter` | Key ring `secrets-bucket` | `blossm secret create` makes a key per secret and encrypts with it |
| Viewer roles for KMS, DNS, logging, Cloud Run and buckets | Project | Reading state and logs |

`roles/iam.serviceAccountAdmin` lets the operator act as any service. It
stays so that a new service deploys with one command.

#### Setup commands

Set these once in the shell that runs the commands. Every command names its
project and account explicitly, and its region or location where one applies.

```bash
OPERATOR="<OPERATOR_ACCOUNT>"
BUILD="<BUILD_IDENTITY>"
RUNTIME="<SESSION_RUNTIME_IDENTITY>"
EXECUTER="<EXECUTER_IDENTITY>"
SERVICE="us-east1-event-store-core-session-623237703"
RING="us-east1-event-store-core-session-623237703-blockchain"
```

Order matters. Steps 1 to 4 are everything the dry run needs. The dry run in
step 5 confirms the generated names. Steps 6 to 8 create the keys and the
bindings that a real deployment needs, and step 9 deploys.

##### 1. Service accounts

```bash
gcloud iam service-accounts create blossm-build \
  --display-name="Blossm build and deploy" \
  --project=blossm-network-development --account="$OPERATOR"

gcloud iam service-accounts create blossm-session \
  --display-name="Blossm core session event store runtime" \
  --project=blossm-network-development --account="$OPERATOR"

gcloud iam service-accounts create executer \
  --display-name="Blossm Tasks and Scheduler invoker" \
  --project=blossm-network-development --account="$OPERATOR"
```

##### 2. Password secret

The service connects as `blossm_runtime` to database `blossm` through the
`/cloudsql/blossm-network-development:us-east1:blossm-pg` socket. Both already
exist, see [Database role](#database-role). The only thing missing is the
password where Cloud Run can read it.

Store the password already chosen for `blossm_runtime` as version 1 of a new
secret. Do not choose a new one and do not change the role's password. Type it
at the prompt in your own terminal only. Never paste it into a chat, an agent
prompt, a file or a command argument. The value is read without echo and piped
on standard input, so it never appears in an argument, the shell history or
this repository. `printf '%s'` adds no trailing newline.

```bash
gcloud secrets create blossm-postgres-password \
  --replication-policy=user-managed --locations=us-east1 \
  --project=blossm-network-development --account="$OPERATOR"

printf 'PostgreSQL password for blossm_runtime: ' >&2
IFS= read -rs BLOSSM_PG_PASSWORD
printf '\n' >&2
printf '%s' "$BLOSSM_PG_PASSWORD" | gcloud secrets versions add blossm-postgres-password \
  --data-file=- \
  --project=blossm-network-development --account="$OPERATOR"
unset BLOSSM_PG_PASSWORD
```

Then label the secret. From `0.0.2005` the check reads a password secret
with no `blossm-password-state` label as `DRIFT`, and one labelled
`paired-v1` that holds version 1 alone, enabled, as `READY`. The label
is your word that version 1 is the password `blossm_runtime` has:
nothing reads what the secret holds. Give it only once you have
confirmed that. The rule's home is `passwordState` in
`@blossm/gcp-project-contract`. This project's secret was labelled on
2026-12-14, see [Project checks run here](#project-checks-run-here).

```bash
gcloud secrets update blossm-postgres-password \
  --update-labels=blossm-password-state=paired-v1 \
  --project=blossm-network-development --account="$OPERATOR"
```

`config.yaml` pins version `"1"`. Rotating the password means changing it in
SQL, adding a secret version, updating that pin and redeploying.

##### 3. Build identity, for the dry run

`blossm deploy` uploads the source to `gs://blossm-network-development_cloudbuild`,
gcloud's default staging bucket, and the build reads it from there. This is the
only bucket the session event store involves.

```bash
gcloud storage buckets create gs://blossm-network-development_cloudbuild \
  --location=us-east1 --uniform-bucket-level-access --public-access-prevention \
  --project=blossm-network-development --account="$OPERATOR"

gcloud storage buckets add-iam-policy-binding gs://blossm-network-development_cloudbuild \
  --member="serviceAccount:$BUILD" --role=roles/storage.objectViewer \
  --project=blossm-network-development --account="$OPERATOR"

gcloud projects add-iam-policy-binding blossm-network-development \
  --member="serviceAccount:$BUILD" --role=roles/logging.logWriter --condition=None \
  --account="$OPERATOR"
```

| Grant | Generated step |
| --- | --- |
| `storage.objectViewer` on the staging bucket | Fetch the submitted source |
| `logging.logWriter` | The build sets `CLOUD_LOGGING_ONLY` for a named build identity |

##### 4. Operator deploy bindings

The operator submits the build as `blossm-build`.

```bash
gcloud iam service-accounts add-iam-policy-binding "$BUILD" \
  --member="user:$OPERATOR" --role=roles/iam.serviceAccountUser \
  --project=blossm-network-development --account="$OPERATOR"

gcloud storage buckets add-iam-policy-binding gs://blossm-network-development_cloudbuild \
  --member="user:$OPERATOR" --role=roles/storage.objectAdmin \
  --project=blossm-network-development --account="$OPERATOR"

for ROLE in roles/cloudbuild.builds.editor roles/serviceusage.serviceUsageConsumer \
  roles/logging.viewer; do
  gcloud projects add-iam-policy-binding blossm-network-development \
    --member="user:$OPERATOR" --role="$ROLE" --condition=None \
    --account="$OPERATOR"
done
```

##### 5. Dry run

Requires steps 1, 3 and 4, and the Node 26.15.1 frozen npm install (`npm ci`) from
[Toolbox release](#toolbox-release) so that `@blossm/cli` `0.0.2020` is the
installed CLI. It does not require the secret, the KMS keys or any binding from
steps 6 to 8.

The CLI calls `gcloud builds submit` with the project but no account, so the
active gcloud account is used. Setting it for the one command keeps the account
explicit without changing the gcloud configuration.
`"$(npm root)/.bin/blossm"` runs the CLI installed in this repository,
found from the procedure directory too, in that directory, and fails
rather than run any other one.

```bash
cd services/core/domains/session/event_store

CLOUDSDK_CORE_ACCOUNT="$OPERATOR" "$(npm root)/.bin/blossm" deploy --dry-run -e development
```

A dry run is not local. It submits a real Cloud Build that installs
dependencies, runs the unit tests and runs the integration tests against a
disposable PostgreSQL container inside the build. It does not touch `blossm-pg`
or KMS, creates no keys, pushes no image and deploys nothing. Check that it
passes, and that the service and ring names in its output match
[Generated names](#generated-names). If they differ, stop and correct `$SERVICE`,
`$RING` and this guide before step 6.

##### 6. Per-store blockchain keys

Only after step 5 confirmed `$RING`. Key rings and keys cannot be deleted, and
key versions are billed.

The generator creates these during a real deployment if they are absent. Creating
them first lets the runtime bindings in step 8 exist before the service starts.
The flags mirror the generator's.

```bash
gcloud kms keyrings create "$RING" --location=global \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys create private --keyring="$RING" --location=global \
  --purpose=encryption --rotation-period=90d --next-rotation-time=+p90d \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys create producer --keyring="$RING" --location=global \
  --purpose=asymmetric-signing --default-algorithm=pq-sign-ml-dsa-65 \
  --project=blossm-network-development --account="$OPERATOR"
```

The service signs with the newest enabled ML-DSA version of `producer`, and
each block carries the public key of the version that signed it. See
[Signing keys](#signing-keys).

##### 7. Build identity, for deployment

These add to the two grants from step 3.

```bash
gcloud artifacts repositories add-iam-policy-binding blossm --location=us-east1 \
  --member="serviceAccount:$BUILD" --role=roles/artifactregistry.writer \
  --project=blossm-network-development --account="$OPERATOR"

gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" \
  --member="serviceAccount:$BUILD" --role=roles/iam.serviceAccountUser \
  --project=blossm-network-development --account="$OPERATOR"

gcloud iam service-accounts add-iam-policy-binding "$EXECUTER" \
  --member="serviceAccount:$BUILD" --role=roles/iam.serviceAccountUser \
  --project=blossm-network-development --account="$OPERATOR"

for ROLE in roles/run.admin roles/cloudtasks.queueAdmin roles/pubsub.admin \
  roles/cloudscheduler.admin roles/cloudkms.admin; do
  gcloud projects add-iam-policy-binding blossm-network-development \
    --member="serviceAccount:$BUILD" --role="$ROLE" --condition=None \
    --account="$OPERATOR"
done
```

What each grant is for, from the generated build steps:

| Grant | Generated step |
| --- | --- |
| `artifactregistry.writer` on `blossm` | `docker push` |
| `cloudkms.admin` | Describe the ring and keys, find them present and skip creation. Create a ring or key that is absent, and set who may use a key |
| `run.admin`, `serviceAccountUser` on `blossm-session` | `gcloud run deploy --service-account`, and set who may call a service, which `run.developer` cannot do |
| `cloudtasks.queueAdmin` | Describe, create and update both queues, and set the retry and logging policy on each at every deploy |
| `pubsub.admin` | Describe and create the five topics. For a command that runs on events, and for a projection: make its subscription, set its delivery again when it is already there, and make the project's `event-dead-letters` topic and subscription, and set who may publish to and read from them, which `pubsub.editor` cannot do |
| `cloudscheduler.admin`, `serviceAccountUser` on `executer` | Describe, create and update both jobs with an `executer` OIDC token |

The five roles in the loop are project-wide because the build creates the
resources they act on. Everything else is bound on one resource. With
`logging.logWriter` from step 3 they are the build identity's six project
roles. The one home of that list is `grants.build.project` in
`@blossm/gcp-project-contract`, the Blossm CLI's project contract.

On `blossm-network-development` the owner read the project's policy on
2026-12-14. The build identity held those six, and also `roles/run.developer`,
`roles/pubsub.editor`, `roles/cloudtasks.admin`, and
`roles/resourcemanager.projectIamAdmin` under the condition titled
`grant-cloudsql-client-only`. The owner removed `run.developer`,
`pubsub.editor` and `cloudtasks.admin` that day: `run.admin` and
`pubsub.admin` contain the first two, and the third is broader than the
`cloudtasks.queueAdmin` the build needs. The build identity now holds the six
and the conditional `projectIamAdmin` on the project, and no other project
role. No deploy has run since the removal: the first one proves
`cloudtasks.queueAdmin` is enough. The read of 2026-11-20 in
[SESSION_START_DEPLOYMENT.md](SESSION_START_DEPLOYMENT.md) shows the earlier
state.

##### 8. Runtime identity, before deployment

```bash
gcloud projects add-iam-policy-binding blossm-network-development \
  --member="serviceAccount:$RUNTIME" --role=roles/cloudsql.client --condition=None \
  --account="$OPERATOR"

gcloud secrets add-iam-policy-binding blossm-postgres-password \
  --member="serviceAccount:$RUNTIME" --role=roles/secretmanager.secretAccessor \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys add-iam-policy-binding private --keyring="$RING" --location=global \
  --member="serviceAccount:$RUNTIME" --role=roles/cloudkms.cryptoKeyEncrypter \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys add-iam-policy-binding producer --keyring="$RING" --location=global \
  --member="serviceAccount:$RUNTIME" --role=roles/cloudkms.signer \
  --project=blossm-network-development --account="$OPERATOR"

gcloud kms keys add-iam-policy-binding producer --keyring="$RING" --location=global \
  --member="serviceAccount:$RUNTIME" --role=roles/cloudkms.publicKeyViewer \
  --project=blossm-network-development --account="$OPERATOR"

gcloud iam service-accounts add-iam-policy-binding "$EXECUTER" \
  --member="serviceAccount:$RUNTIME" --role=roles/iam.serviceAccountUser \
  --project=blossm-network-development --account="$OPERATOR"
```

| Grant | Runtime use |
| --- | --- |
| `cloudsql.client` | The Cloud Run socket to `blossm-pg`. Cloud SQL has no per-instance policy, so this is a project binding. It is the only instance in the project. This is an IAM role for reaching the instance, not a database privilege, and it changes nothing about `blossm_runtime`. |
| `secretAccessor` on this one secret | Cloud Run binds version 1 as `PG_PASSWORD` |
| `cryptoKeyEncrypter` on `private` | Encrypts block contents. The session store is not public. |
| `signer` and `publicKeyViewer` on `producer` | Signs blocks and reads the public key |
| `serviceAccountUser` on `executer` | Block continuation enqueues a task that carries an `executer` token |

##### 9. Deploy

Requires every earlier step: a passing dry run with matching names, the secret
from step 2, the keys from step 6 and the bindings from steps 7 and 8.

```bash
cd services/core/domains/session/event_store

CLOUDSDK_CORE_ACCOUNT="$OPERATOR" "$(npm root)/.bin/blossm" deploy -e development
```

##### 10. After the first deployment

The topics, queues and service now exist and can receive their bindings. Until
these are in place, Scheduler calls are rejected and events cannot be published.

```bash
gcloud run services add-iam-policy-binding "$SERVICE" --region=us-east1 \
  --member="serviceAccount:$EXECUTER" --role=roles/run.invoker \
  --project=blossm-network-development --account="$OPERATOR"

gcloud tasks queues add-iam-policy-binding event-store-core-session-create-block \
  --location=us-east1 \
  --member="serviceAccount:$RUNTIME" --role=roles/cloudtasks.enqueuer \
  --project=blossm-network-development --account="$OPERATOR"

for TOPIC in start.session.core save.session.core upgrade.session.core \
  change-scene.session.core terminate.session.core; do
  gcloud pubsub topics add-iam-policy-binding "$TOPIC" \
    --member="serviceAccount:$RUNTIME" --role=roles/pubsub.publisher \
    --project=blossm-network-development --account="$OPERATOR"
done
```

Queue `event-store-core-session` receives writes from command services. None is
deployed, so nothing is granted on it yet.

##### 11. Verify

```bash
gcloud run services describe "$SERVICE" --region=us-east1 \
  --format="yaml(status.url,status.conditions,spec.template.spec.serviceAccountName,metadata.annotations,spec.template.metadata.annotations)" \
  --project=blossm-network-development --account="$OPERATOR"

gcloud run services get-iam-policy "$SERVICE" --region=us-east1 \
  --project=blossm-network-development --account="$OPERATOR"

gcloud scheduler jobs run event-store-core-session-check-in --location=us-east1 \
  --project=blossm-network-development --account="$OPERATOR"

gcloud scheduler jobs describe event-store-core-session-check-in --location=us-east1 \
  --format="yaml(state,status,lastAttemptTime,httpTarget.uri)" \
  --project=blossm-network-development --account="$OPERATOR"
```

Expected: the URL equals the one in [Generated names](#generated-names), the
identity is `blossm-session`, ingress is `all`, the Cloud SQL instance annotation
is present, the IAM policy has `executer` as its only invoker with no `allUsers`,
and the check-in attempt succeeds. Schema `core_session` with five tables should
exist in database `blossm`. The first scheduled block at 05:00 exercises the KMS
bindings. Only this evidence makes the service ready.

### Views

Views are kept in PostgreSQL too (`defaults.viewStore: postgres`), apart from
events: a database, a login role and a password secret of their own on the
same instance. That is set up once. Nothing is set up by hand for a view
store: its deployment makes its identity and grants it the instance and the
secret, and the store makes its own schema, table and indexes when it starts.

Run each step yourself, in order. Done on 2026-12-07 with two temporary
operator roles, both removed afterwards: `roles/secretmanager.admin` (steps 1,
4 and 5) and `roles/cloudsql.admin` (steps 2 and 3).

1. See what lets the build identity grant a runtime identity the existing
   password secret. The views secret needs the same and no more.

   ```bash
   gcloud secrets get-iam-policy blossm-postgres-password \
     --project=blossm-network-development --account="$OPERATOR"
   gcloud projects get-iam-policy blossm-network-development \
     --flatten="bindings[].members" \
     --filter="bindings.members:serviceAccount:<BUILD_IDENTITY>" \
     --format="table(bindings.role,bindings.condition.title)" \
     --billing-project=blossm-network-development --account="$OPERATOR"
   ```

2. The database.

   ```bash
   gcloud sql databases create blossm_views --instance=blossm-pg \
     --project=blossm-network-development --account="$OPERATOR"
   ```

3. The login role, in SQL as the instance's administrator, with database
   `blossm_views` chosen. Use Cloud SQL Studio in the console: `gcloud sql
   connect` timed out from the operator's machine. Made in SQL and not with
   `gcloud sql users create`, which would join it to `cloudsqlsuperuser` (see
   [Database role](#database-role)). `pg_trgm` lets a search for part of a
   word use an index. It is added here once, so that no view store's login
   has to.

   ```sql
   CREATE ROLE blossm_views_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
   REVOKE ALL ON DATABASE blossm_views FROM PUBLIC;
   GRANT CONNECT, CREATE ON DATABASE blossm_views TO blossm_views_runtime;
   CREATE EXTENSION IF NOT EXISTS pg_trgm;
   ```

   Then its password, typed at the prompt; keep it for step 4. The query
   after it confirms the role is still no superuser and a member of nothing.

   ```bash
   gcloud sql users set-password blossm_views_runtime --instance=blossm-pg \
     --prompt-for-password \
     --project=blossm-network-development --account="$OPERATOR"
   ```

   ```sql
   SELECT rolsuper, rolcreatedb, rolcreaterole,
     ARRAY(SELECT b.rolname FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid WHERE m.member = r.oid) AS member_of
   FROM pg_roles r WHERE rolname = 'blossm_views_runtime';
   ```

4. The password secret, typed at the prompt and never pasted anywhere else.

   ```bash
   gcloud secrets create blossm-views-postgres-password \
     --replication-policy=user-managed --locations=us-east1 \
     --project=blossm-network-development --account="$OPERATOR"
   IFS= read -rs BLOSSM_VIEWS_PG_PASSWORD
   printf '%s' "$BLOSSM_VIEWS_PG_PASSWORD" | gcloud secrets versions add blossm-views-postgres-password \
     --data-file=- --project=blossm-network-development --account="$OPERATOR"
   unset BLOSSM_VIEWS_PG_PASSWORD
   ```

   Then the label, by the rule in [step 2](#2-password-secret) of the
   setup commands: give it only once you have confirmed that version 1 is
   the password `blossm_views_runtime` has. This step is new with
   `0.0.2005`. This project's views secret was given the label on
   2026-12-15, see [Project checks run here](#project-checks-run-here).

   ```bash
   gcloud secrets update blossm-views-postgres-password \
     --update-labels=blossm-password-state=paired-v1 \
     --project=blossm-network-development --account="$OPERATOR"
   ```

5. The build identity's right to grant on that secret, as step 1 showed it
   has on the other: `roles/secretmanager.admin` on the one secret.

   ```bash
   gcloud secrets add-iam-policy-binding blossm-views-postgres-password \
     --member="serviceAccount:<BUILD_IDENTITY>" \
     --role="roles/secretmanager.admin" \
     --project=blossm-network-development --account="$OPERATOR"
   ```

Not done here: whether `blossm_views_runtime` can connect to database
`blossm`. PostgreSQL lets every role connect to a database unless that is
revoked from `PUBLIC`, and it can read nothing there without grants.

#### Push delivery to projections

A projection receives its events by Pub/Sub push, delivered as the identity
`cloud-run-pubsub-invoker` (the name is fixed in the generator). That identity
is made once; each projection's deployment then lets it call that projection
and makes the subscriptions. Done on 2026-12-07, before the first projection.

```bash
gcloud iam service-accounts create cloud-run-pubsub-invoker \
  --display-name="Pub/Sub push delivery to projections" \
  --project=blossm-network-development --account="$OPERATOR"
gcloud iam service-accounts add-iam-policy-binding \
  <PUSH_IDENTITY> \
  --member="serviceAccount:<BUILD_IDENTITY>" \
  --role="roles/iam.serviceAccountUser" \
  --project=blossm-network-development --account="$OPERATOR"
```

The identity holds no role of its own. The build's grant on it is what
making a push subscription that delivers as it requires. The Pub/Sub agent
needed no token grant: the first delivery arrived without one.

A command that runs on events is pushed its notices as the same identity,
from `@blossm/cli` `0.0.1989`. `comms.email.send-auth-code` is the first: it
runs on each `issue` event of the challenge store. `system.key.create` is
another, on each `create` event of the key store, and so are
`core.challenge.answer` on each `answer` event of the challenge store,
`core.scene.register` on each `register` event of the scene store and
`system.node.register` on each `register` event of the node store. Such a
command's deployment, and a projection's, lets the identity call it, makes
its subscription or sets the delivery of the one that is there, and makes the project's one
`event-dead-letters` topic and pull subscription if they are not there, with
the grants Pub/Sub's own account needs to move a notice to them. How to look
at a dead letter and send it again is under [Dead letters](#dead-letters).

### Grants removed by hand

- A deployment grants the keys a procedure declares and never takes one
  away. `session.upgrade` no longer signs: after it is deployed, remove its
  runtime identity's `cloudkms.signer` and `cloudkms.viewer` on `jwt/access`
  by hand. Only `session.access` signs access tokens.
- A deployment never takes an invoker or queue grant away either.
  `challenge.issue` no longer reads the account store, and the challenge
  gateway no longer routes to `challenge.issue`: once both are deployed,
  remove those three grants by hand.
- Removing these grants needs more than the operator's standing roles: give
  the operator `roles/cloudkms.admin`, `roles/run.admin` and
  `roles/cloudtasks.admin` on the project for the time it takes, wait a
  minute or two, and take them away afterwards. All five removals were done
  on development on 2026-12-08.

```bash
# Take away the signing grant `session.upgrade` no longer uses.
for ROLE in roles/cloudkms.signer roles/cloudkms.viewer; do
  gcloud kms keys remove-iam-policy-binding access --keyring=jwt --location=global \
    --member=serviceAccount:<SESSION_UPGRADE_RUNTIME_IDENTITY> \
    --role="$ROLE" --project=blossm-network-development --account="$OPERATOR"
done

# Take away what `challenge.issue` and the challenge gateway no longer use.
gcloud run services remove-iam-policy-binding us-east1-event-store-core-account-1976011256 \
  --region=us-east1 --project=blossm-network-development \
  --member='serviceAccount:<CHALLENGE_ISSUE_RUNTIME_IDENTITY>' \
  --role=roles/run.invoker --account="$OPERATOR"
gcloud tasks queues remove-iam-policy-binding event-store-core-account \
  --location=us-east1 --project=blossm-network-development \
  --member='serviceAccount:<CHALLENGE_ISSUE_RUNTIME_IDENTITY>' \
  --role=roles/cloudtasks.enqueuer --account="$OPERATOR"
gcloud run services remove-iam-policy-binding us-east1-command-core-challenge-is-3479535689 \
  --region=us-east1 --project=blossm-network-development \
  --member='serviceAccount:<CHALLENGE_GATEWAY_RUNTIME_IDENTITY>' \
  --role=roles/run.invoker --account="$OPERATOR"
```

### Token keys made by hand

The instructions for the operator to make the three token keys by hand,
once, in ring `jwt`, written before `blossm project setup` made signing
keys:

```bash
gcloud kms keyrings create jwt --location=global \
  --project=blossm-network-development --account="$OPERATOR"

for KEY in access challenge updates; do
  gcloud kms keys create "$KEY" --keyring=jwt --location=global \
    --purpose=asymmetric-signing --default-algorithm=pq-sign-ml-dsa-65 \
    --project=blossm-network-development --account="$OPERATOR"
done
```

### Moving a key made before ML-DSA

A key created with an elliptic-curve algorithm keeps its name. Its default
algorithm is changed, a version is added, and the old version is disabled.
This was done in `blossm-network-development` for `jwt/access`, `jwt/updates`
and the `producer` key of each store deployed before 2026-12-03. The
elliptic-curve version of each was disabled on 2026-12-04, after a sign-in
with the new versions.

```bash
gcloud kms keys update access --keyring=jwt --location=global \
  --default-algorithm=pq-sign-ml-dsa-65 \
  --project=blossm-network-development --account="$OPERATOR"
gcloud kms keys versions create --key=access --keyring=jwt --location=global \
  --project=blossm-network-development --account="$OPERATOR"
gcloud kms keys versions disable 1 --key=access --keyring=jwt --location=global \
  --project=blossm-network-development --account="$OPERATOR"
```


### Not covered

- **Other services.** The other event stores, and all facts, commands and
  gateways. Each needs its own runtime identity and bindings. The session start
  path is deployed, see
  [SESSION_START_DEPLOYMENT.md](SESSION_START_DEPLOYMENT.md). From
  `@blossm/cli` `0.0.1964` a procedure names its runtime identity in its
  `blossm.yaml` and its deployment grants its own access, including
  `run.invoker` on the stores it calls.
- **Buckets.** The secrets and roles buckets, and the `secrets-bucket` KMS ring,
  are read by gateways and by services using encrypted secrets, not by this
  event store. `config.yaml` names both buckets for `development`; this event
  store does not read either.
- **JWT keys and DNS.** The global `jwt` ring, domain mapping and DNS records
  belong with the gateways, see
  [SESSION_START_DEPLOYMENT.md](SESSION_START_DEPLOYMENT.md).
- **Staging and production.** Not configured. Deploying to them fails.
- **Redis and MongoDB.** Not used. The previous addresses are removed. The
  cache is under [The cache](#the-cache).

### Unverified

Local verification on 2026-11-19 assembled this exact session procedure with the
companion Toolbox source. Its generated Node24.22.1 service ran against a
disposable PostgreSQL17 database, using workspace-linked packages: all nine
generated handler and HTTP integration checks passed. The generated build names,
Cloud SQL attachment, secret reference and service identities match this guide.
That run predates the release. The published packages have since been verified
in the registry, see [Release history](#release-history). The subsequent registry-installed session verification is recorded in
[Release history](#release-history). These checks do not establish container-build
or live GCP behavior.

These follow from reading the generator and gcloud's documented behavior. None
has been run.

- The service name, and so the ring name and URL, until the dry run in step 5
  confirms them.
- That the dry run needs only the grants in steps 3 and 4. If the build fails
  on a missing permission, add the one it names, not a broader role.
- That the Cloud Run socket connects with connector enforcement `REQUIRED` and
  SSL mode `ENCRYPTED_ONLY`. The socket is a Cloud SQL connector and is
  documented as satisfying both. The first deployment proves it.
- That gcloud accepts the pre-created staging bucket with bucket-level bindings
  only. Its ownership check may need `storage.buckets.list` on the project.
- That `gcloud builds submit` streams logs and reports the result correctly when
  the build logs to Cloud Logging only.
- Unconfigured bucket environment variables are omitted. The PostgreSQL
  entrypoint does not read secrets or roles buckets.
- Whether the `cloudsql.client` binding should carry an IAM condition naming the
  instance, and whether the project-wide build roles should become custom roles.
