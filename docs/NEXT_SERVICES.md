# What a service needs from the environment

As the operator reported on 2026-12-07, every procedure of the core auth
network is deployed in `development`: see the [README](../README.md#status)
for what that rests on. This page lists what a
procedure of this network needs from the environment, and what is still
done by hand here. What any procedure needs, and what `blossm project check`
and `blossm project setup` read and make for it, is the Toolbox's: see
[Setup deployment infrastructure](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/README.md#setup-deployment-infrastructure)
and [Access granted by each deployment](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/packages/cli/utils/merge_cli_template/README.md#access-granted-by-each-deployment),
at the source of the pinned `@blossm/cli` `0.0.2013`. Read this page before
the first deploy of a new procedure, or of any procedure into a new
environment.

**The operator runs every gcloud command here.** For `development` the
`secrets-bucket` and `email` key rings, the `email/address` key and both
buckets were made on 2026-12-04, and `config.yaml` names the buckets.

`yarn deploy-all --plan` lists every procedure in the order it has to be
deployed, with what on this page still blocks each one. It reads only this
repository. `yarn deploy-all` then deploys the ready ones in that order and
stops at the first whose service does not come up as expected: a new ready
revision, running as the procedure's own identity, with no error in its log,
and for a gateway an answer on `/_check-in`. `--from <directory>` resumes.

| Topic | This project | Still to do |
| --- | --- | --- |
| Runtime identity | One service account per service, named in the procedure's `blossm.yaml` | The build identity's one-time leave to grant a store its database, see below |
| Secrets | A `secrets-bucket` key ring and a storage bucket, named in `config.yaml` | Store a new secret before the first deploy of what reads it. The deployment grants each reader |
| Roles | A storage bucket for `roles.yaml` files, named in `config.yaml` | Nothing by hand: a gateway's deployment uploads its domain's file and grants itself read |
| Dependencies | Each procedure lists the packages it adds in `blossm.yaml`, at exact versions, with its `yarn.lock` | Nothing: `yarn check-wiring` fails an import the image does not install |

## 1. Runtime identity

`config.yaml` names no runtime identity: there is no default for a procedure
to fall back on, and so none that would lend one service's access to another.
Every procedure names its own in its `blossm.yaml`, and the keys it uses.
`yarn check-wiring` fails one that names none, shares one, or names one longer
than Google's 30 characters, in every service tree, and fails a
`runtimeServiceAccounts` under `vendors.cloud.gcp` in `config.yaml`:

```yaml
runtimeServiceAccounts:
  development: blossm-<domain>-<name>@<project>.iam.gserviceaccount.com

# Only if the procedure signs, verifies, encrypts or decrypts with a KMS key.
keys:
  - ring: jwt
    name: access
    use: sign
```

An event store is `blossm-<domain>`, a command gateway `blossm-<domain>-gateway`
and a fact gateway `blossm-<domain>-fact-gateway`.

From `@blossm/cli` `0.0.1964` the deployment then does the rest: it creates
the account if it is missing and grants it the services it calls, the queues
it enqueues to and the keys it declares. The first deploy of a new identity
needs a deployer who holds `roles/iam.serviceAccountAdmin`. So does the first
deploy of a service that queues tasks: tasks are delivered as the service's
own identity, and the deployer gives it leave to act as itself. See
[Access granted by each deployment](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/packages/cli/utils/merge_cli_template/README.md#access-granted-by-each-deployment).

From `@blossm/cli` `0.0.1967` an event store's build also grants its identity
the database: `roles/cloudsql.client` on the project and the password secret.
The build identity needs leave to make those two grants, set up once per
environment, see
[What the build identity needs for a PostgreSQL store](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/packages/cli/utils/merge_cli_template/README.md#what-the-build-identity-needs-for-a-postgresql-store).
A declared key must exist before the deploy that grants it. `jwt/access`,
`jwt/challenge`, `jwt/updates` and `email/address` do.

From `@blossm/cli` `0.0.1979` the deployment also grants read of the secrets
bucket (section 2) and the roles bucket (section 3) to the procedures that use
them. The build identity holds `roles/storage.admin` on those two buckets to do
so, given once on 2026-12-04. It can therefore replace or delete their
objects, see `services/core/RISKS.md`.

`config.yaml` names no identity for procedures to share, and `blossm-session`
is the session event store's own, named in its `blossm.yaml`. Removing the
shared one changed no deployment: under `@blossm/cli` `0.0.1999` it was read
only for a procedure that named none, and every deployed procedure named its
own. A procedure that names none is failed by `yarn check-wiring`, and from
`@blossm/cli` `0.0.2000` the CLI refuses to deploy one, and refuses a
`config.yaml` that names an identity to share.

## 2. Secrets

The key ring `secrets-bucket` and the secrets bucket are made by
`blossm project setup`, which also gives the operator the roles on them
that storing a secret takes: see
[Setting up a project's APIs, registry, identities and buckets](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/README.md#setting-up-a-projects-apis-registry-identities-and-buckets).
`config.yaml` names the bucket under `secretsBuckets`. A secret is a file
`<name>.txt.encrypted` in that bucket, encrypted with a key of the same
name in the ring. `blossm secret create` makes the key if needed, encrypts
and uploads.

Procedures that read a secret, and so cannot work until it exists:

| Secret | Read by |
| --- | --- |
| `email-hmac-key` | `core.challenge.issue`, `core.session.save` |
| `railgun-authenticator-password` | `comms.email.send-auth-code` |
| `twilio-account-sid`, `twilio-auth-token` | `comms.sms.send` |

The email command's own README names its secret `mailgun-api-key`, and the
code reads `railgun-authenticator-password`. Settle the name before storing it.

Store each secret from a file, so that the value stays out of the command
line and the shell's history. Run from the root of this repository, where
`config.yaml` is, after an application default login as the operator, as
[Caller name secret](DEVELOPMENT_SETUP.md#caller-name-secret) explains:

```bash
(
  set -eu
  SECRET_FILE=<a file holding the value>
  gcloud auth application-default login --account="$OPERATOR"
  test -s "$SECRET_FILE"
  if env -u GOOGLE_APPLICATION_CREDENTIALS \
    "$(yarn --silent bin blossm)" secret create <name> -f "$SECRET_FILE" -e development; then
    rm -f "$SECRET_FILE"
  else
    echo "Not stored, or not known to be: the value is kept in $SECRET_FILE. Store it from that file again." >&2
    exit 1
  fi
)
```

The block stops at the first step that fails, refuses an empty file, and
removes the file only once the value is stored.

Each service that reads a secret needs two things:

- Decrypt on the secret's key. Declare it and the deployment grants it:

  ```yaml
  keys:
    - ring: secrets-bucket
      name: email-hmac-key
      use: decrypt
  ```

- Read on the bucket. The deployment grants it to a procedure that declares
  the key above: see
  [Access granted by each deployment](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/packages/cli/utils/merge_cli_template/README.md#access-granted-by-each-deployment).

Not verified: whether a build's own test suites read real secrets. If one
does, the build identity needs the same two grants.

## 3. Roles

Every gateway route that requires a privilege looks up the caller's roles in
the roles bucket, which `blossm project setup` makes and `config.yaml`
names under `rolesBuckets`: see
[Setting up a project's APIs, registry, identities and buckets](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/README.md#setting-up-a-projects-apis-registry-identities-and-buckets).
With no bucket named, any such route fails. Routes with `privileges: none`
do not read it. Nothing is uploaded by hand: deploying a domain's command
or fact gateway uploads the `roles.yaml` beside the gateway's folder. A
changed role file takes effect when one of its domain's gateways is
deployed again. A role file deleted from the repository stays in the bucket
until someone deletes it there, and every file in the bucket counts.

Roles files exist for `core.account`, `core.group`, `core.scene`,
`system.node` and `system.key`. What a person may do in a scene is their role
in its group. `core.group` defines the two rungs; the other three each add
what an admin may do there, and files that name the same role add up. The routes that
require a privilege today, and so need the bucket, are `core.scene`
`delete`, `system.node` `verify`, `system.key` `create` and `revoke`,
`system.connection` `open` and
`system.updates` `push`. The deployment grants each such gateway read on the
bucket.

## 4. Dependencies

What a service image installs, and how a procedure adds packages, is under
[Procedure locks](DEVELOPMENT_SETUP.md#procedure-locks).

`yarn check-wiring` fails a pull request that adds an import the image does
not install, and `yarn check-imports` fails one that imports a name a
package does not export.

## 5. Session gateway routes

The session command gateway routes `start`, `save`, `terminate` and
`change-scene`. What each does is in
[CORE_AUTH_BEHAVIOUR.md](CORE_AUTH_BEHAVIOUR.md).

## 6. Environments

`config.yaml` defines only `development`. Some procedures carry `env` blocks
for `production`, `staging` and `sandbox` from earlier use. They are inert
until those environments get a project, registry and identities.

## 7. Views

Views are kept in PostgreSQL (`@blossm/postgres-view-store`,
`vendors.viewStore` in `config.yaml`), in a database of their own. What a
store kept in PostgreSQL needs, and what `blossm project setup` makes of
it, is under
[A store kept in PostgreSQL](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/README.md#a-store-kept-in-postgresql). This
network's database and login names are under
[This network's choices](DEVELOPMENT_SETUP.md#this-networks-choices). There
are two, each with its projection: `sessions`, behind the view gateway
scoped to the `session` context, and `scenes`, shown by group, behind the root
view gateway. A view with another context needs its own gateway. What they
leave open is in [views/RISKS.md](../views/RISKS.md).

## 8. Rate limiting

Nothing limits how fast a client may call a gateway until the environment has
a load balancer with a Cloud Armor policy. `config.yaml` names one under
`vendors.cloud.gcp.loadBalancers.<env>`; without an entry, gateways are mapped
straight onto their services as before. The operator creates the shared parts
once, see
[Gateways behind a load balancer](https://github.com/blossm-network/toolbox/blob/6bb3d1beb0e66e9771dfea6f10d819b1e9fec18a/packages/cli/utils/merge_cli_template/README.md#gateways-behind-a-load-balancer). Sign-in
codes are limited per caller only behind it, see `services/core/RISKS.md`.

## 9. Known risks

Each service lists what it knowingly leaves open in its own `RISKS.md`:
[core](../services/core/RISKS.md), [system](../services/system/RISKS.md),
[views](../views/RISKS.md).
