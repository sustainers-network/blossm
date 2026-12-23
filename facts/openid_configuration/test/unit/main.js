import * as chai from "chai";

const { expect } = chai;

import main from "../../main.js";

const network = "some.network";
process.env.NETWORK = network;

describe("Fact unit tests", () => {
  it("returns OpenID discovery metadata for this network", async () => {
    const result = await main();

    expect(result).to.deep.equal({
      headers: {
        "Cache-Control": "public, max-age=300",
      },
      response: {
        issuer: `https://f.${network}`,
        jwks_uri: `https://f.${network}/.well-known/jwks.json`,
        token_endpoint: `https://c.session.core.${network}/refresh`,
        id_token_signing_alg_values_supported: ["ML-DSA-65"],
        token_endpoint_auth_methods_supported: ["none"],
        response_types_supported: ["token"],
        grant_types_supported: [
          "refresh_token",
          "urn:ietf:params:oauth:grant-type:token-exchange",
        ],
      },
    });
  });
});
