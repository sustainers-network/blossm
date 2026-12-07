# Blossm services

The Blossm core-layer services: sessions, accounts, principals, roles, scenes and
the domains built on them. They are built with the Toolbox library, which supplies
the procedure runtime and the `blossm` CLI. See the
[Toolbox documentation](https://github.com/blossm-network/toolbox) for how
procedures are written, tested and connected to a core layer.

They are working towards providing projects built on top access to progressive
business model experiments.

This repository was previously named Dia. Historical paths such as
`github.com/mejango/dia` and the package name in `package.json` are kept as
source identifiers.

## Status

As of 2026-12-07 the core auth network is deployed in the `development`
environment (project `blossm-network-development`, region `us-east1`, network
`blossm.network`, served at `development.blossm.network`). That is every
procedure `yarn deploy-all --plan` lists except
`services/comms/domains/sms/commands/send`, which has no provider: the event
stores, commands, facts and gateways of `services/core`, `services/system` and
the email domain, the `public-key` fact with its gateway, and two views on
PostgreSQL, `sessions` and `scenes`, with their projections and view gateways.
The end-to-end run of that day had 67 steps pass and 1 wait.
`services/wallet`, `services/jb` and `services/shop` are left out of every
check and deploy. `config.yaml` holds that one environment: there is no
staging or production profile.

- **How it behaves.** [docs/CORE_AUTH_BEHAVIOUR.md](docs/CORE_AUTH_BEHAVIOUR.md)
  has a row for every command, fact, store, projection and view, with the
  tests that prove it. `yarn check-behaviour` fails a pull request that adds a
  procedure or route without one. What each service knowingly leaves open is
  in its `RISKS.md`: [core](services/core/RISKS.md),
  [system](services/system/RISKS.md), [views](views/RISKS.md).
- **Toolbox CLI.** `package.json` pins `@blossm/cli` to exactly `0.0.1987`.
  Install with Node 24.22.1, Yarn Classic 1.22.22 and
  `yarn install --frozen-lockfile`.
- **Setup.** One-time setup of an environment, done by the operator, is in
  [the development setup guide](docs/DEVELOPMENT_SETUP.md). What each kind of
  procedure needs from the environment is in
  [docs/NEXT_SERVICES.md](docs/NEXT_SERVICES.md).
  [The session start guide](docs/SESSION_START_DEPLOYMENT.md) is the dated
  record of the first four services.
- **Real-time updates** go through a self-hosted Pushpin, set up by hand
  once per environment: see [the updates guide](docs/UPDATES.md).
- **End-to-end checks** play the deployed network through its public
  gateways: see [tools/e2e/README.md](tools/e2e/README.md). Run them after
  every deploy.

## Deploying

`yarn deploy-all --plan` prints every procedure in the order it has to be
deployed, and reads only this repository. Deploy only what a change touches:
`yarn deploy-all --only <directory>`, once per procedure. Each deployed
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
