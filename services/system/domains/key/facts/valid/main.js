// Whether the key that the caller's own context names as its `origin` is
// still good: it exists, is not revoked, and its node's scene is there with
// the key's principal in its group. `session.start` sends as that origin the
// key its caller's token names, or the one that token's session comes from.
// The
// key's fact gateway sends the context of the token its caller holds, so a
// session of another network can ask about the key it came from and about no
// other: the origin is written by `session.start` alone, into a token this
// network signs. A request with no token, or a token with no origin, has no
// key to be good. What
// makes a key good is decided by the `state` fact, which is also what a
// strict route's key check reads, so the two cannot disagree. Only the
// answer leaves here, never what `state` holds.
// The answer is one caller's, read from a token that can come in a cookie, so
// nothing between here and the caller may keep it for the next.
const answer = (valid) => ({
  response: { valid },
  headers: { "Cache-Control": "no-store" },
});

export default async ({ context, readFactFn }) => {
  // Check the session's origin key when present; otherwise check a node
  // connection token's own key so satellite gateways can verify revoked keys
  // without reading key.state directly.
  const root =
    context?.origin !== undefined ? context.origin?.root : context?.key?.root;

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
