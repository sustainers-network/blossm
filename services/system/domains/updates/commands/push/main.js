import deps from "./deps.js";

export const CHANNEL_BUS = "blossm_updates";
// PostgreSQL NOTIFY limit is 8000 bytes; keep a 500-byte safety margin.
const MAX_ENVELOPE_BYTES = 7500;

const channelsFor = ({ payload, context }) => {
  const network = context ? context.network : process.env.NETWORK;
  const principals = payload.principals?.length
    ? payload.principals
    : payload.principal
      ? [payload.principal]
      : [undefined];
  const keys = payload.keys?.length
    ? payload.keys
    : payload.key
      ? [payload.key]
      : [undefined];

  const channels = new Set();
  try {
    for (const principal of principals) {
      for (const key of keys) {
        channels.add(
          deps.channelName({
            name: payload.name,
            network,
            context: payload.context,
            ...(key !== undefined && { key }),
            ...(principal !== undefined && { principal }),
          }),
        );
      }
    }
  } catch (error) {
    if (error instanceof TypeError)
      throw deps.badRequestError.message("This channel isn't valid.");
    throw error;
  }
  return [...channels];
};

const publishFrame = async (frame) => {
  const text = JSON.stringify(frame);
  if (deps.isRedisConfigured()) {
    await deps.redisPublish({ channel: CHANNEL_BUS, payload: text });
  } else {
    await deps.pgNotify({
      ...(await deps.pgEnvConnection()),
      channel: CHANNEL_BUS,
      payload: text,
    });
  }
};

// Chunk channels so every NOTIFY/PubSub envelope stays <= MAX_ENVELOPE_BYTES.
// If even a 1-channel envelope with `view` exceeds the budget, strip `view` so
// subscribers still receive the invalidation hint and re-fetch.
const buildEnvelopes = (channels, data) => {
  let effectiveData = data;
  if (
    effectiveData.view !== undefined &&
    Buffer.byteLength(
      JSON.stringify({ k: "u", cs: [channels[0]], d: effectiveData }),
      "utf8",
    ) > MAX_ENVELOPE_BYTES
  ) {
    const { view: _dropped, ...hint } = effectiveData;
    effectiveData = hint;
  }

  const envelopes = [];
  let batch = [];
  for (const ch of channels) {
    const candidate = [...batch, ch];
    const size = Buffer.byteLength(
      JSON.stringify({ k: "u", cs: candidate, d: effectiveData }),
      "utf8",
    );
    if (batch.length > 0 && size > MAX_ENVELOPE_BYTES) {
      envelopes.push({ k: "u", cs: batch, d: effectiveData });
      batch = [ch];
    } else {
      batch = candidate;
    }
  }
  if (batch.length > 0) {
    envelopes.push({ k: "u", cs: batch, d: effectiveData });
  }
  return envelopes;
};

const ACCOUNT_CREDENTIAL_ACTIONS = new Set([
  "set-password",
  "enable-two-factor",
  "disable-two-factor",
  "enable-authenticator",
  "regenerate-recovery-codes",
]);

export default async ({ operation, payload, context, queryAggregatesFn }) => {
  // Stateless Pub/Sub event consumer: emit SSE close control frames on session
  // termination/compromise, account credential rotation, key revocation, or
  // node suspension.
  if (operation) {
    const { domain, service, action, root } = operation.source?.headers || {};
    if (
      service === "core" &&
      domain === "session" &&
      (action === "terminate" || action === "compromise") &&
      root
    ) {
      await publishFrame({ k: "c", session: root });
    } else if (
      service === "core" &&
      domain === "account" &&
      ACCOUNT_CREDENTIAL_ACTIONS.has(action) &&
      root
    ) {
      const exceptSession = operation.source?.payload?.credentialVersionSession;
      await publishFrame({
        k: "c",
        account: root,
        ...(exceptSession && { exceptSession }),
      });
    } else if (
      service === "system" &&
      domain === "key" &&
      action === "revoke" &&
      root
    ) {
      await publishFrame({ k: "c", key: root });
    } else if (
      service === "system" &&
      domain === "node" &&
      action === "suspend" &&
      root &&
      queryAggregatesFn
    ) {
      const keys = await queryAggregatesFn({
        domain: "key",
        service: "system",
        queryPairs: [{ key: "domain.root", value: root }],
      });
      for (const entry of keys || []) {
        const keyRoot = entry?.headers?.root || entry?.root;
        if (keyRoot) await publishFrame({ k: "c", key: keyRoot });
      }
    }
    return;
  }

  const channels = channelsFor({ payload, context });
  const data = {
    ...(payload.view && { view: payload.view }),
    id: payload.id,
    ...(payload.trace && { trace: payload.trace }),
    type: payload.type,
  };

  const envelopes = buildEnvelopes(channels, data);
  for (const envelope of envelopes) {
    await publishFrame(envelope);
  }
};
