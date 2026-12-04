# Real-time updates: Pushpin

How a client hears that a view changed, and how to set up the one piece of
that which is not a Blossm procedure. Fanout Cloud used to do this job. It is
now [Pushpin](https://pushpin.org), the open-source proxy Fanout Cloud was
built on, run on one small VM in the project.

## How it works

1. **Subscribe.** A view store answers a read with an updates address:
   `https://updates.<core network>/channel?name=...`. That name is the Pushpin
   VM. Pushpin passes the request to the `system.updates` fact gateway, which
   checks the caller's `updates` token and runs the `channel` fact. The fact
   answers with `Grip-Hold: stream` and `Grip-Channel: <channel>`. Those two
   headers tell Pushpin to keep the client's connection open and remember its
   channel. The gateway's part ends there.
2. **Publish.** When a projection changes a view it calls
   `system.updates.push`. The command builds the channel name and posts one
   item to Pushpin's publish port. Pushpin writes it to every connection held
   on that channel.

Pushpin keeps nothing. A push is a hint that a view changed, sent to whoever
is connected at that moment. A client that connects, or reconnects, reads the
view again. See [the system service's risks](../services/system/RISKS.md).

## What is where

| Piece | Where |
| --- | --- |
| VM startup script, with both images pinned by digest | [`infra/pushpin/startup.sh`](../infra/pushpin/startup.sh) |
| Proof that the pinned image holds, publishes and reaches a TLS origin | `node infra/pushpin/prove.mjs` (needs Docker) |
| Publish address and the command's network | `env` and `vpcEgress` in [`push/blossm.yaml`](../services/system/domains/updates/commands/push/blossm.yaml) |
| Headers that make Pushpin hold a stream | [`channel/main.js`](../services/system/domains/updates/facts/channel/main.js) |

## The boundary

Pushpin's publish port takes anything from anyone who can reach it, so
reaching it is the whole control:

- Pushpin has a VPC network of its own, `updates`. No rule from another
  network applies to it, and a new network admits nothing until a rule says so.
- The VM is in subnet `pushpin` at the fixed private address `10.90.0.2`. The
  publish port is bound to that address only.
- `system.updates.push` is the only service deployed into subnet
  `updates-push` (`vpcEgress` in its `blossm.yaml`). One firewall rule admits
  that subnet's range to port 5561. Cloud Run cannot be matched more narrowly
  than by subnet, so **nothing else may ever be put in `updates-push`**.
- From the internet only ports 80 and 443 are open, to Caddy, which holds the
  certificate and passes requests to Pushpin's client port. There is no SSH
  rule.

## Setup, once per environment

The operator runs these. Values are for development.

Temporary operator roles, removed at the end: `roles/compute.admin`,
`roles/dns.admin`, `roles/iam.serviceAccountAdmin` and
`roles/iam.serviceAccountUser`.

```bash
PROJECT=blossm-network-development
REGION=us-east1
HOST=updates.development.blossm.network

# The updates fact gateway Pushpin passes requests to: its Cloud Run service
# name, the project number and the region.
GATEWAY=us-east1-fact-gateway-system-updat-708597054-514604832519.us-east1.run.app

# Network: two subnets, and the only two ways in.
gcloud compute networks create updates --project=$PROJECT --subnet-mode=custom
gcloud compute networks subnets create pushpin --project=$PROJECT \
  --network=updates --region=$REGION --range=10.90.0.0/28
gcloud compute networks subnets create updates-push --project=$PROJECT \
  --network=updates --region=$REGION --range=10.90.1.0/26
gcloud compute firewall-rules create updates-clients --project=$PROJECT \
  --network=updates --direction=INGRESS --allow=tcp:80,tcp:443 \
  --source-ranges=0.0.0.0/0 --target-tags=pushpin
gcloud compute firewall-rules create updates-publish --project=$PROJECT \
  --network=updates --direction=INGRESS --allow=tcp:5561 \
  --source-ranges=10.90.1.0/26 --target-tags=pushpin

# A fixed public address, and an identity that can only write logs.
gcloud compute addresses create pushpin --project=$PROJECT --region=$REGION
gcloud iam service-accounts create blossm-pushpin --project=$PROJECT
gcloud projects add-iam-policy-binding $PROJECT --condition=None \
  --member="serviceAccount:blossm-pushpin@$PROJECT.iam.gserviceaccount.com" \
  --role=roles/logging.logWriter

# The VM. Run from the repository root, for the startup script.
gcloud compute instances create pushpin --project=$PROJECT --zone=$REGION-b \
  --machine-type=e2-micro --image-family=cos-stable --image-project=cos-cloud \
  --network-interface=subnet=pushpin,private-network-ip=10.90.0.2,address=pushpin \
  --tags=pushpin --shielded-secure-boot \
  --service-account=blossm-pushpin@$PROJECT.iam.gserviceaccount.com \
  --scopes=logging-write \
  --metadata=updates-host=$HOST,updates-gateway-host=$GATEWAY,google-logging-enabled=true \
  --metadata-from-file=startup-script=infra/pushpin/startup.sh

# The public name. Caddy gets its certificate once this resolves.
ADDRESS=$(gcloud compute addresses describe pushpin --project=$PROJECT \
  --region=$REGION --format="value(address)")
ZONE=$(gcloud dns managed-zones list --project=$PROJECT \
  --filter="dnsName=development.blossm.network." --format="value(name)")
gcloud dns record-sets create $HOST. --project=$PROJECT --zone=$ZONE \
  --type=A --ttl=300 --rrdatas=$ADDRESS
```

Then deploy `services/system/domains/updates/commands/push`. Its deploy puts
the service in subnet `updates-push`. If the build is refused the subnet, the
build identity needs `roles/compute.networkUser` on that subnet and nothing
wider.

## Check

```bash
# Routing and TLS: our gateway answers, through Caddy and Pushpin.
curl -s https://updates.development.blossm.network/channel
# {"statusCode":401,"code":"InvalidCredentials","message":"Token not found.",...}

# The publish port is not reachable from outside: this must time out.
curl -m 5 http://$ADDRESS:5561/publish/
```

A publish from the command shows in the VM's logs
(`resource.type="gce_instance"`, text `publish`).

Checked on 2026-12-04: the deployed `push` command, called directly with a
payload naming a test channel, answered `204`. It answers that only when
Pushpin accepts the publish, so the command reaches the publish port through
the VPC.

Not checked yet: a client receiving a real update in the cloud. The `channel`
fact asks a view gateway for the channel name, and no view store is deployed.
`infra/pushpin/prove.mjs` shows the same exchange locally with a stand-in
gateway.

## Change and recovery

- **The gateway's address changes, or an image is updated:** update the
  metadata or `startup.sh`
  (`gcloud compute instances add-metadata pushpin ...`), then
  `gcloud compute instances reset pushpin --zone=us-east1-b`. The startup
  script runs at every boot and rebuilds both containers.
- **The VM restarts:** every open stream drops and clients reconnect. The
  certificate survives in the `caddy-data` volume.
- **The VM is lost:** create it again with the command above. The address,
  network and DNS record are separate and stay.
- **One VM only.** Pushpin keeps subscriptions in memory, so a second
  instance would need Pushpin's own clustering.
