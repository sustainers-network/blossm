import { createHash } from "node:crypto";
import gcpKms from "@blossm/gcp-kms";
import { hash } from "@blossm/crypt";
import { badRequest } from "@blossm/errors";

export default {
  createHash,
  decrypt: gcpKms.decrypt,
  hash,
  badRequestError: badRequest,
};
