import deps from "./deps.js";

const PUBLIC_KEYS = new Set(["access", "updates"]);

// The public key of one version of jwt/access (or jwt/updates when asked), as
// PEM. A token names the version that signed it, and a gateway on another
// network asks for it here. A key name outside the allowlist or a version that
// does not exist, is not enabled, or is not ML-DSA is not found.
export default async ({ query: { key: name = "access", version } = {} } = {}) => {
  if (!PUBLIC_KEYS.has(name))
    throw deps.notFoundError.message("This key version isn't found.");

  const key = await deps.publicKey({
    ring: "jwt",
    key: name,
    location: "global",
    version,
    project: process.env.GCP_PROJECT,
  });

  if (!key) throw deps.notFoundError.message("This key version isn't found.");

  return { response: { key } };
};
