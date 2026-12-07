import deps from "./deps.js";
import { MILLISECONDS_IN_HOUR } from "@blossm/duration-consts";

const ONE_HOUR = MILLISECONDS_IN_HOUR;

export default async ({ context, claims }) => {
  // An hour from now, read once and before the signing key is fetched.
  const inAnHour = deps.fineTimestamp() + ONE_HOUR;

  return {
    response: {
      token: await deps.createJwt({
        options: {
          issuer: claims.iss,
          subject: claims.sub,
          audience: claims.aud,
          // An hour, unless the access token's own expiry is sooner, so
          // this token can't outlive it.
          expiresAt:
            inAnHour < Date.parse(claims.exp)
              ? deps.stringFromDate(new Date(inAnHour))
              : claims.exp,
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
