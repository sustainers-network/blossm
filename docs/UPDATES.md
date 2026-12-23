# Real-time updates: Cloud Run native SSE

How a client hears that a view changed, with zero extra always-on VM or Redis
infrastructure at baseline spend.

## How it works

1. **Subscribe.** A view store answers a read with an updates address:
   `https://f.updates.system.<core network>/channel?name=...`. That gateway
   (`services/system/domains/updates/fact_gateway`) verifies the caller's
   `jwt/updates` token and runs the local `channel` handler (`local: true`,
   `timeout: 3600s`, `concurrency: 500`) directly in the gateway process.
   The handler asks the view gateway for the canonical channel name, opens an
   SSE stream (`Content-Type: text/event-stream; charset=utf-8`), sends a
   `: keep-alive` heartbeat every 25 seconds, and closes cleanly with
   `event: reconnect` after 5 minutes (or on `SIGTERM` drain) so clients
   re-authenticate and re-fetch state.
2. **Fan-out bus ($0 default, optional Redis).** By default, the gateway lazily
   opens a dedicated PostgreSQL `LISTEN blossm_updates` connection against the
   existing Cloud SQL `viewStore` database when the first subscriber connects,
   and closes it after 30 seconds at zero subscribers. When `REDIS_CONNECTION`
   is configured for higher scale, it uses Redis Pub/Sub on `blossm_updates`
   instead without code changes.
3. **Publish & live revocation.** Projections batch recipient principals and
   keys into `system.updates.push`, which emits chunked `pg_notify` (or Redis
   `PUBLISH`) frames under 7,500 UTF-8 bytes (omitting oversized `view` bodies
   so invalidation hints always fit). `system.updates.push` also subscribes
   statelessly (`store: false`) to `terminate.session.core`,
   `compromise.session.core`, and `revoke.key.system` to broadcast close
   control frames that immediately disconnect active SSE streams for that
   session or key (including sessions carrying that key as `origin`).

A push is a hint, not a durable delivery. A client that connects or reconnects
reads the view again. See [the system service's risks](../services/system/RISKS.md).

## What is where

| Piece | Where |
| --- | --- |
| Native SSE gateway config (`local: true`, `timeout: 3600s`, `concurrency: 500`, `postgres: viewStore`) | [`fact_gateway/blossm.yaml`](../services/system/domains/updates/fact_gateway/blossm.yaml) |
| In-memory SSE subscriber hub, PG `LISTEN` / Redis `SUBSCRIBE`, 5-min TTL & drain | [`fact_gateway/services.js`](../services/system/domains/updates/fact_gateway/services.js) |
| Batched publisher and session/key revocation close emitter | [`push/main.js`](../services/system/domains/updates/commands/push/main.js) |

## Cleanup of legacy Pushpin infrastructure

The legacy Pushpin VM, Caddy proxy, and private `updates` VPC (`infra/pushpin/`)
have been removed from this repository. If a legacy Pushpin VM or `updates`
VPC exists in an older development project, the operator can remove those
Compute Engine and DNS resources once the updated `updates` gateway and `push`
command are deployed.
