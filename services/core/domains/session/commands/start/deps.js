import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import uuid from "@blossm/uuid";
import { invalidCredentials } from "@blossm/errors";

export default {
  createJwt,
  signer: gcpKms.signer,
  uuid,
  invalidCredentialsError: invalidCredentials,
};
