import { createHash } from "node:crypto";
import gcpKms from "@blossm/gcp-kms";
import { badRequest, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  decrypt: gcpKms.decrypt,
  badRequestError: badRequest,
  invalidArgumentError: invalidArgument,
};
