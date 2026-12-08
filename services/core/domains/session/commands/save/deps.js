import { createHash } from "node:crypto";

import difference from "@blossm/array-difference";
import { invalidArgument, badRequest } from "@blossm/errors";
import gcpKms from "@blossm/gcp-kms";
import hmac from "@blossm/hmac";
import gcpSecret from "@blossm/gcp-secret";

export default {
  createHash,
  difference,
  encrypt: gcpKms.encrypt,
  hmacCreate: hmac.create,
  secret: gcpSecret.get,
  invalidArgumentError: invalidArgument,
  badRequestError: badRequest,
};
