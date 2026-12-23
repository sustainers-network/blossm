import redis from "@blossm/redis";
import channelName from "@blossm/channel-name";
import { badRequest } from "@blossm/errors";

let pgMod;
const pg = async () =>
  (pgMod ??= (await import("@blossm/postgres-database")).default);

export default {
  channelName,
  badRequestError: badRequest,
  isRedisConfigured: () =>
    typeof redis.isConfigured == "function"
      ? redis.isConfigured()
      : Boolean(process.env.REDIS_CONNECTION),
  redisPublish: (...args) => redis.publish(...args),
  pgEnvConnection: async () => (await pg()).envConnection(),
  pgNotify: async (opts) => (await pg()).notify(opts),
};
