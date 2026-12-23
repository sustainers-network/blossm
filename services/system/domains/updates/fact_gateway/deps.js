import request from "@blossm/request";
import redis from "@blossm/redis";
import { forbidden } from "@blossm/errors";

let pgMod;
const pg = async () =>
  (pgMod ??= (await import("@blossm/postgres-database")).default);

let serverMod;
const server = async () =>
  (serverMod ??= await import("@blossm/server"));

export default {
  get: request.get,
  forbiddenError: forbidden,
  isRedisConfigured: () =>
    typeof redis.isConfigured == "function"
      ? redis.isConfigured()
      : Boolean(process.env.REDIS_CONNECTION),
  redisSubscribe: (...args) => redis.subscribe(...args),
  pgEnvConnection: async () => (await pg()).envConnection(),
  pgListen: async (opts) => (await pg()).listen(opts),
  onDrain: async (fn) => {
    const mod = await server();
    if (typeof mod.onDrain == "function") return mod.onDrain(fn);
    return () => {};
  },
};
