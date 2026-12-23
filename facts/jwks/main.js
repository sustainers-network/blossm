import deps from "./deps.js";

const PUBLIC_KEYS = ["access", "updates"];
const PUBLIC_KEY_SET = new Set(PUBLIC_KEYS);

// All enabled ML-DSA-65 public keys of jwt/access and jwt/updates (or one named
// key from that allowlist) as an RFC 7517 JWKS of AKP JWKs with namespaced kids
// (`access-<version>`, `updates-<version>`).
export default async ({ query: { key: name } = {} } = {}) => {
  if (name !== undefined && !PUBLIC_KEY_SET.has(name))
    throw deps.notFoundError.message("This key isn't found.");

  const names = name ? [name] : PUBLIC_KEYS;
  const groups = await Promise.all(
    names.map((key) =>
      deps.publicKeys({
        ring: "jwt",
        key,
        location: "global",
        project: process.env.GCP_PROJECT,
      }),
    ),
  );

  return {
    headers: {
      "Cache-Control": "public, max-age=300",
    },
    response: {
      keys: groups.flat(),
    },
  };
};
