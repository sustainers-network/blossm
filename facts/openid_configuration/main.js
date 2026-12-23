// OpenID Connect discovery metadata for this Blossm network. Any verifier or
// external relying party starts here to learn the canonical issuer URL, the
// ML-DSA-65 JWKS endpoint and the token refresh endpoint.
export default async () => {
  const network = process.env.NETWORK;
  const issuerHost = `f.${network}`;
  const issuer = `https://${issuerHost}`;
  const tokenHost = `c.session.core.${network}`;

  return {
    headers: {
      "Cache-Control": "public, max-age=300",
    },
    response: {
      issuer,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
      token_endpoint: `https://${tokenHost}/refresh`,
      id_token_signing_alg_values_supported: ["ML-DSA-65"],
      token_endpoint_auth_methods_supported: ["none"],
      response_types_supported: ["token"],
      grant_types_supported: [
        "refresh_token",
        "urn:ietf:params:oauth:grant-type:token-exchange",
      ],
    },
  };
};
