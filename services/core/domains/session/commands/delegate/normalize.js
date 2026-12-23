export default async (payload) => ({
  agent: payload.agent,
  scopes: payload.scopes,
  ...(payload.allowedRoots !== undefined && {
    allowedRoots: payload.allowedRoots,
  }),
  ...(payload.maxCost !== undefined && { maxCost: payload.maxCost }),
  ...(payload.expiresIn !== undefined && { expiresIn: payload.expiresIn }),
});
