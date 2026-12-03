import deps from "./deps.js";
import { MILLISECONDS_IN_HOUR } from "@blossm/duration-consts";

const ONE_HOUR = MILLISECONDS_IN_HOUR;

export default async ({ context, claims }) => ({
  response: {
    token: await deps.createJwt({
      options: {
        issuer: claims.iss,
        subject: claims.sub,
        audience: claims.aud,
        expiresIn: Math.min(
          ONE_HOUR,
          Date.parse(claims.exp) - deps.fineTimestamp()
        ),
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
});
