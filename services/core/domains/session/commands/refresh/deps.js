import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import { invalidCredentials } from "@blossm/errors";

export default {
  createHash,
  randomBytes,
  timingSafeEqual,
  createJwt,
  signer: gcpKms.signer,
  invalidCredentialsError: invalidCredentials,
};
