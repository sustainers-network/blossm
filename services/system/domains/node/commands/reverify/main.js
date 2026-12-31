import deps from "./deps.js";

// Seven-day grace window before a node whose DNS TXT proof is missing or
// failing is automatically suspended.
export const GRACE_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;

const TRIES = 3;
const DNS_TIMEOUT_MS = 5 * 1000;

const resolveTxtWithTimeout = async (record) => {
  let timer;
  try {
    return await Promise.race([
      deps.resolveTxt(record),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("DNS lookup timed out.")),
          DNS_TIMEOUT_MS,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const writeWithRetry = async ({ root, aggregateFn, logEventsFn, decide }) => {
  for (let attempt = 1; ; attempt++) {
    const current = await aggregateFn(root);
    const event = decide(current);
    if (!event) return false;
    try {
      await logEventsFn([
        {
          ...event,
          root,
          correctNumber: current.lastEventNumber + 1,
        },
      ]);
      return true;
    } catch (error) {
      if (error.statusCode != 412 || attempt == TRIES) throw error;
    }
  }
};

// Re-checks `_blossm.<network>` TXT (`blossm-node=<node root>`) for every
// verified node. Records `record-verification-failure` on first failure,
// emits `suspend` once continuous failure reaches GRACE_PERIOD_MS (7 days),
// and emits `verify` if a failing or suspended node restores its DNS record.
export default async ({ queryAggregatesFn, aggregateFn, logEventsFn }) => {
  const nodes = await queryAggregatesFn({
    domain: "node",
    service: "system",
    queryPairs: [],
  });

  const now = deps.stringDate();
  const nowMs = Date.parse(now);

  let checked = 0;
  let recovered = 0;
  let failing = 0;
  let suspended = 0;
  let errors = 0;

  for (const entry of nodes || []) {
    const root = entry?.headers?.root || entry?.root;
    const state = entry?.state || {};
    if (!root || !state.verified || !state.network) continue;

    checked++;
    const record = `_blossm.${state.network}`;
    const value = `blossm-node=${root}`;

    let dnsValid = true;
    if (process.env.NODE_ENV != "local") {
      const found = await resolveTxtWithTimeout(record).catch(() => []);
      dnsValid = found.some((chunks) => chunks.join("") == value);
    }

    try {
      if (dnsValid) {
        if (state.verificationFailingSince || state.suspended) {
          const wrote = await writeWithRetry({
            root,
            aggregateFn,
            logEventsFn,
            decide: (current) =>
              current.state.verificationFailingSince || current.state.suspended
                ? { action: "verify", payload: { verified: now } }
                : null,
          });
          if (wrote) recovered++;
        }
        continue;
      }

      if (state.suspended) continue;

      if (!state.verificationFailingSince) {
        const wrote = await writeWithRetry({
          root,
          aggregateFn,
          logEventsFn,
          decide: (current) =>
            !current.state.suspended && !current.state.verificationFailingSince
              ? {
                  action: "record-verification-failure",
                  payload: { verificationFailingSince: now },
                }
              : null,
        });
        if (wrote) failing++;
        continue;
      }

      const failingSinceMs = Date.parse(state.verificationFailingSince);
      if (
        Number.isFinite(failingSinceMs) &&
        nowMs - failingSinceMs >= GRACE_PERIOD_MS
      ) {
        const wrote = await writeWithRetry({
          root,
          aggregateFn,
          logEventsFn,
          decide: (current) => {
            if (current.state.suspended || !current.state.verificationFailingSince)
              return null;
            const since = Date.parse(current.state.verificationFailingSince);
            if (!Number.isFinite(since) || nowMs - since < GRACE_PERIOD_MS)
              return null;
            return { action: "suspend", payload: { suspended: now } };
          },
        });
        if (wrote) suspended++;
      } else {
        failing++;
      }
    } catch {
      errors++;
    }
  }

  return {
    statusCode: errors > 0 ? 500 : 200,
    response: { checked, recovered, failing, suspended, errors },
  };
};
