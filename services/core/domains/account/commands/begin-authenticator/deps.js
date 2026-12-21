import { createHash, randomBytes } from "node:crypto";
import { compare } from "@blossm/crypt";
import gcpKms from "@blossm/gcp-kms";
import { badRequest, conflict, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  randomBytes,
  compare,
  encrypt: gcpKms.encrypt,
  badRequestError: badRequest,
  conflictError: conflict,
  invalidArgumentError: invalidArgument,
};
