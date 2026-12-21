import { createHash } from "node:crypto";
import { hash, compare } from "@blossm/crypt";
import { badRequest, conflict, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  hash,
  compare,
  badRequestError: badRequest,
  conflictError: conflict,
  invalidArgumentError: invalidArgument,
};
