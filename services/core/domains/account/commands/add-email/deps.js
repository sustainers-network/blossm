import { createHash } from "node:crypto";
import gcpKms from "@blossm/gcp-kms";
import hmac from "@blossm/hmac";
import gcpSecret from "@blossm/gcp-secret";
import { badRequest, conflict, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  encrypt: gcpKms.encrypt,
  hmacCreate: hmac.create,
  secret: gcpSecret.get,
  badRequestError: badRequest,
  conflictError: conflict,
  invalidArgumentError: invalidArgument,
};
