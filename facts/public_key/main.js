import deps from "./deps.js";

// The public key of one version of jwt/access, as PEM. A token names the
// version that signed it, and a gateway on another network asks for it here.
// A version that does not exist, is not enabled or is not ML-DSA is not found.
export default async ({ query: { version } = {} }) => {
  const key = await deps.publicKey({
    ring: "jwt",
    key: "access",
    location: "global",
    version,
    project: process.env.GCP_PROJECT,
  });

  if (!key) throw deps.notFoundError.message("This key version isn't found.");

  return { response: { key } };
};
