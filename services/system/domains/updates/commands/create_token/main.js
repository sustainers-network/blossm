import deps from "./deps.js";
import { MILLISECONDS_IN_HOUR } from "@blossm/duration-consts";

const ONE_HOUR_MS = MILLISECONDS_IN_HOUR;

const expirySeconds = (exp) => {
  if (typeof exp == "number" && Number.isFinite(exp)) return Math.floor(exp);
  if (typeof exp == "string" && Number.isFinite(Date.parse(exp)))
    return Math.floor(Date.parse(exp) / 1000);
  return undefined;
};

export default async ({ context, claims = {} }) => {
  // An hour from now, read once and before the signing key is fetched.
  const inAnHourSec = Math.floor((deps.fineTimestamp() + ONE_HOUR_MS) / 1000);
  const callerExpSec = expirySeconds(claims.exp);
  const expiresAt =
    callerExpSec !== undefined ? Math.min(inAnHourSec, callerExpSec) : undefined;

  return {
    response: {
      token: await deps.createJwt({
        options: {
          issuer: claims.iss || `https://${`f.${process.env.NETWORK}`}`,
          subject: claims.sub,
          audience: claims.aud,
          // An hour, unless the access token's own expiry is sooner, so
          // this token can't outlive it.
          expiresAt,
        },
        payload: {
          context,
        },
        // The newest enabled version of the key, named in the token.
        ...(await deps.signer({
          ring: "jwt",
          key: "updates",
          location: "global",
          project: process.env.GCP_PROJECT,
        })),
      }),
    },
  };
};
