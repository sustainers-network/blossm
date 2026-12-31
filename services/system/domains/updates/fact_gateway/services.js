import deps from "./deps.js";

export const CHANNEL_BUS = "blossm_updates";
export const HEARTBEAT_MS = 25_000;
export const STREAM_TTL_MS = 5 * 60 * 1000;
export const IDLE_DISCONNECT_MS = 30_000;

const plain = (value) =>
  typeof value == "string" && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value);

const addToIndex = (map, key, client) => {
  if (!key) return;
  let set = map.get(key);
  if (!set) {
    set = new Set();
    map.set(key, set);
  }
  set.add(client);
};

const removeFromIndex = (map, key, client) => {
  if (!key) return;
  const set = map.get(key);
  if (!set) return;
  set.delete(client);
  if (set.size === 0) map.delete(key);
};

const writeSse = (res, chunk) => {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(chunk);
  } catch {
    // Client already disconnected.
  }
};

export const createHub = ({
  heartbeatMs = HEARTBEAT_MS,
  streamTtlMs = STREAM_TTL_MS,
  idleDisconnectMs = IDLE_DISCONNECT_MS,
} = {}) => {
  const byChannel = new Map();
  const bySession = new Map();
  const byAccount = new Map();
  const byKey = new Map();
  const allClients = new Set();

  let busPromise = null;
  let busHandle = null;
  let idleTimer = null;
  let drainRegistered = false;

  const closeClient = (client, eventName, payload) => {
    if (client.closed) return;
    client.closed = true;
    clearInterval(client.heartbeat);
    clearTimeout(client.ttl);
    allClients.delete(client);
    removeFromIndex(byChannel, client.channel, client);
    removeFromIndex(bySession, client.sessionRoot, client);
    removeFromIndex(byAccount, client.accountRoot, client);
    for (const keyRoot of client.keyRoots) {
      removeFromIndex(byKey, keyRoot, client);
    }
    if (eventName) {
      writeSse(
        client.res,
        `event: ${eventName}\ndata: ${JSON.stringify(payload ?? {})}\n\n`,
      );
    }
    if (!client.res.writableEnded && !client.res.destroyed) {
      try {
        client.res.end();
      } catch {
        // Ignore already-closed stream.
      }
    }
    if (allClients.size === 0) scheduleIdleClose();
  };

  const broadcastReconnect = () => {
    for (const client of [...allClients]) {
      closeClient(client, "reconnect", {});
    }
  };

  const handleBusMessage = (raw) => {
    let msg;
    try {
      msg = typeof raw == "string" ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!msg || typeof msg != "object") return;

    if (msg.k === "u" && Array.isArray(msg.cs) && msg.d !== undefined) {
      const frame = `data: ${JSON.stringify(msg.d)}\n\n`;
      const delivered = new Set();
      for (const channel of msg.cs) {
        const clients = byChannel.get(channel);
        if (!clients) continue;
        for (const client of clients) {
          if (delivered.has(client)) continue;
          delivered.add(client);
          writeSse(client.res, frame);
        }
      }
      return;
    }

    if (msg.k === "c") {
      if (msg.session) {
        const clients = bySession.get(msg.session);
        if (clients) {
          for (const client of [...clients]) {
            closeClient(client, "closed", { reason: "session_terminated" });
          }
        }
      }
      if (msg.account) {
        const clients = byAccount.get(msg.account);
        if (clients) {
          for (const client of [...clients]) {
            if (msg.exceptSession && client.sessionRoot === msg.exceptSession)
              continue;
            closeClient(client, "closed", { reason: "credentials_changed" });
          }
        }
      }
      if (msg.key) {
        const clients = byKey.get(msg.key);
        if (clients) {
          for (const client of [...clients]) {
            closeClient(client, "closed", { reason: "key_revoked" });
          }
        }
      }
    }
  };

  const closeBus = async () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    const handle = busHandle;
    busHandle = null;
    busPromise = null;
    if (handle?.close) {
      try {
        await handle.close();
      } catch {
        // Best-effort cleanup.
      }
    }
  };

  const scheduleIdleClose = () => {
    if (idleTimer || !busHandle) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (allClients.size === 0) {
        void closeBus();
      }
    }, idleDisconnectMs);
    idleTimer.unref?.();
  };

  const ensureBus = async () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    if (busHandle) return busHandle;
    if (!busPromise) {
      busPromise = (async () => {
        if (!drainRegistered) {
          drainRegistered = true;
          await deps.onDrain(async () => {
            broadcastReconnect();
            await closeBus();
          });
        }
        const handle = deps.isRedisConfigured()
          ? await deps.redisSubscribe({
              channel: CHANNEL_BUS,
              onMessage: handleBusMessage,
              onReconnect: broadcastReconnect,
            })
          : await deps.pgListen({
              ...(await deps.pgEnvConnection()),
              channel: CHANNEL_BUS,
              onMessage: handleBusMessage,
              onReconnect: broadcastReconnect,
            });
        busHandle = handle;
        return handle;
      })().catch((err) => {
        busPromise = null;
        throw err;
      });
    }
    return busPromise;
  };

  const handler = () => async (req, res) => {
    const query = req.query || {};
    const context = req.context || {};
    const token = req.token;

    // Only ask a view gateway of this network or its core network, for a
    // context that the token holds. Names must be plain identifiers.
    if (
      !query.network ||
      ![process.env.NETWORK, process.env.CORE_NETWORK].includes(query.network) ||
      (query.context &&
        (!plain(query.context) || !Object.hasOwn(context, query.context))) ||
      !plain(query.name) ||
      (query.key && !plain(query.key))
    ) {
      throw deps.forbiddenError.message("This channel isn't accessible.");
    }

    const { body: channel } = await deps.get(
      `v${query.context ? `.${query.context}` : ""}.${query.network}`,
      {
        query: {
          name: query.name,
          ...(query.key && { key: query.key }),
        },
        ...(token && {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }),
      },
    );

    await ensureBus();

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    writeSse(res, ": connected\n\n");

    const keyRoots = [
      context.key?.root,
      context.origin?.root,
    ].filter(Boolean);

    const client = {
      res,
      channel,
      sessionRoot: context.session?.root,
      accountRoot: context.account?.root,
      keyRoots,
      closed: false,
      heartbeat: null,
      ttl: null,
    };

    client.heartbeat = setInterval(() => {
      writeSse(res, ": keep-alive\n\n");
    }, heartbeatMs);
    client.heartbeat.unref?.();

    client.ttl = setTimeout(() => {
      closeClient(client, "reconnect", {});
    }, streamTtlMs);
    client.ttl.unref?.();

    allClients.add(client);
    addToIndex(byChannel, channel, client);
    addToIndex(bySession, client.sessionRoot, client);
    addToIndex(byAccount, client.accountRoot, client);
    for (const keyRoot of keyRoots) {
      addToIndex(byKey, keyRoot, client);
    }

    const onDisconnect = () => closeClient(client);
    req.once?.("close", onDisconnect);
    res.once?.("close", onDisconnect);
  };

  return {
    handler,
    handleBusMessage,
    broadcastReconnect,
    closeBus,
    stats: () => ({
      clients: allClients.size,
      channels: byChannel.size,
      sessions: bySession.size,
      accounts: byAccount.size,
      keys: byKey.size,
    }),
  };
};

const defaultHub = createHub();

export default {
  channel: defaultHub.handler,
};
