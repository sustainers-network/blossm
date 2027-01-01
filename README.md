# Blossm services

The Blossm core-layer services: sessions, accounts, principals, roles, scenes and
the domains built on them. They are built with the Toolbox library, which supplies
the procedure runtime and the `blossm` CLI. See the
[Toolbox documentation](https://github.com/blossm-network/toolbox/blob/4ee3ab812be76596e4cb67b5bdd3aa6517bfab61/README.md), at the source of the pinned CLI, for how
procedures are written, tested and connected to a core layer.

They are working towards providing projects built on top access to progressive
business model experiments.

This repository was previously named Dia. Historical paths such as
`github.com/mejango/dia` and the package name in `package.json` are kept as
source identifiers.

## Status

This repository holds the core auth network: the event stores, commands,
facts and gateways of `services/core`, `services/system` and the email domain,
the `public-key` fact with its gateway, and two views on PostgreSQL,
`sessions` and `scenes`, with their projections and view gateways.
`config.yaml` holds one environment, `development` (project
`blossm-network-development`, region `us-east1`, network `blossm.network`,
served at `development.blossm.network`): there is no staging or production
profile. `npm run deploy-all -- --plan` lists every procedure as ready for it.

What is running is not recorded here. As the operator reported on 2026-12-07,
all of the above is deployed in `development`, the SMS command
(`services/comms/domains/sms/commands/send`) was left out of that deployment,
and the end-to-end run of that day had 67 steps pass and 1 wait. Neither the
deployment nor the run leaves a record in this repository.

`services/wallet`, `services/jb` and `services/shop` are outside the checks
that are enforced and outside what `deploy-all` deploys: the checks read them
and count what they find without failing on it. One rule is enforced there
too: each procedure names a runtime identity of its own. Those identities are
only names: no deployment has created them or granted them anything.

- **How it behaves.** [docs/CORE_AUTH_BEHAVIOUR.md](docs/CORE_AUTH_BEHAVIOUR.md)
  has a row for every command, fact, store, projection and view. Each names
  the tests that bear on it and marks what none of them proves. What each
  service knowingly leaves open is in its `RISKS.md`:
  [core](services/core/RISKS.md), [system](services/system/RISKS.md),
  [views](views/RISKS.md). `npm run check-behaviour` fails a pull request that
  adds a procedure or route without a row, or a risks section that no row
  names. It does not check that a row or a risk is true.
- **Comments in `blossm.yaml`.** Each covered `blossm.yaml` says, in a comment
  above it, what each setup block does and what each test case tests.
  `npm run check-comments` fails a pull request that adds one with no comment on
  the line above. It does not check that a comment is true.
- **Toolbox CLI.** `package.json` pins `@blossm/cli` to exactly `0.0.2019`.
  Install with Node 26.15.1, bundled npm 11.21.3 and
  `npm ci`. A procedure that adds packages of its
  own keeps the `package-lock.json` that `blossm lock` writes: see
  [Procedure locks](docs/DEVELOPMENT_SETUP.md#procedure-locks).
- **Setup.** How a Blossm project is set up, checked and made ready is the
  Toolbox's, linked from
  [Where things are](docs/DEVELOPMENT_SETUP.md#where-things-are). This
  network's own choices, operator tools and dated setup records are in
  [the development setup guide](docs/DEVELOPMENT_SETUP.md). What each
  procedure here needs from the environment is in
  [docs/NEXT_SERVICES.md](docs/NEXT_SERVICES.md).
  [The session start guide](docs/SESSION_START_DEPLOYMENT.md) is the
  historical record of the first four services.
- **Real-time updates** go through a self-hosted Pushpin, set up by hand
  once per environment: see [the updates guide](docs/UPDATES.md).
- **End-to-end checks** play the deployed network through its public
  gateways: see [tools/e2e/README.md](tools/e2e/README.md). Run them after
  every deploy.
- **Dead letters** are the notices no command or projection could finish. The owner runs
  `npm run -s dead-letters check` after every deploy and once a day, sends a
  command's again with `npm run -s dead-letters redrive <an event's hash>`, and
  closes a projection's by replaying it: see
  [Dead letters](docs/DEVELOPMENT_SETUP.md#dead-letters).
- **Another network's node** is registered by the owner with
  `npm run -s register-node -- ...`, which keeps the node key's secret in a file
  outside every repository: see
  [Registering another network's node](docs/DEVELOPMENT_SETUP.md#registering-another-networks-node),
  the one home of the core registration sequence.
- **Docs.** `npm run check-docs` fails a pull request with a relative link or
  heading anchor that is not there, an unpaired `owner-excerpt` marker, or
  a CLI version above that is not the one `package.json` and `package-lock.json`
  pin. It does not follow links to other sites.

## Deploying

`npm run deploy-all -- --plan` prints every procedure in the order it has to be
deployed, and reads only this repository. Deploy only what a change touches:
`npm run deploy-all -- --only <directory>`, once per procedure. Each deployed
service is checked before the next starts: a new ready revision, running as
the procedure's own identity, with no error in its log, and for a gateway an
answer on `/_check-in`. Never use `blossm deploy -e all`.

<!-- ## TODOs

#### Organizational

- [ ] Start documentation for dianet.work. 

#### Code 

- [ ]  Add wallet functionality as a service in a way that identities can make use of.
- [ ]  Add ENS accounts.

#### Design

- [ ] -->
