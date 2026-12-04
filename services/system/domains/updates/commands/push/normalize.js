const parts = (object, keys) =>
  Object.fromEntries(keys.map((key) => [key, object[key]]));

// The framework fills an optional object that wasn't sent with an empty one.
// That names no part of a channel, the same as leaving it out.
const given = (object) => object && Object.keys(object).length > 0;

export default async (payload) => ({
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
    principal: parts(payload.principal, ["root", "service", "network"]),
  }),
  ...(payload.key && { key: payload.key }),
});
