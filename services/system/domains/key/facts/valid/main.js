// Whether the key that the caller's own context names as its `origin` is
// still good: it exists, is not revoked, and its node's scene is there with
// the key's principal in its group. `session.start` sends as that origin the
// key its caller's token names, or the one that token's session comes from.
// What
// makes a key good is decided by the `state` fact, which is also what a
// strict route's key check reads, so the two cannot disagree. Only the
// answer leaves here, never what `state` holds.
const answer = (valid) => ({ response: { valid } });

export default async ({ context, readFactFn }) => {
  const root = context?.origin?.root;

  // A key with no root names nothing.
  if (typeof root != "string" || !root) return answer(false);

  try {
    await readFactFn({ name: "state", domain: "key", service: "system", root });
  } catch (err) {
    // Not a good key, or no such key. Anything else is not an answer and is
    // thrown.
    if (err.statusCode != 401 && err.statusCode != 404) throw err;
    return answer(false);
  }

  return answer(true);
};
