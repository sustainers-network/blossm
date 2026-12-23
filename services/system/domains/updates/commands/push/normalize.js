const parts = (object, keys) =>
  Object.fromEntries(keys.map((key) => [key, object[key]]));

// The framework fills an optional object that wasn't sent with an empty one.
// That names no part of a channel, the same as leaving it out.
const given = (object) => object && Object.keys(object).length > 0;

const normalizePrincipal = (p) => parts(p, ["root", "service", "network"]);

export default async (payload) => {
  const principals = Array.isArray(payload.principals)
    ? payload.principals.filter(given).map(normalizePrincipal)
    : undefined;
  const keys = Array.isArray(payload.keys)
    ? payload.keys.filter((k) => typeof k == "string" && k.length > 0)
    : undefined;

  return {
    ...(payload.view && {
      view: payload.view,
    }),
    id: payload.id,
    ...(payload.trace && { trace: payload.trace }),
    type: payload.type,
    name: payload.name,
    ...(given(payload.context) && {
      context: parts(payload.context, ["root", "domain", "service", "network"]),
    }),
    ...(given(payload.principal) && {
      principal: normalizePrincipal(payload.principal),
    }),
    ...(principals?.length && { principals }),
    ...(payload.key && { key: payload.key }),
    ...(keys?.length && { keys }),
  };
};
