import { createHash, randomBytes } from "node:crypto";
import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import uuid from "@blossm/uuid";
import { badRequest, invalidCredentials } from "@blossm/errors";

export default {
  createHash,
  randomBytes,
  createJwt,
  signer: gcpKms.signer,
  uuid,
  badRequestError: badRequest,
  invalidCredentialsError: invalidCredentials,
};
