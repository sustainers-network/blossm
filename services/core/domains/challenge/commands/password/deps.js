import { createHash } from "node:crypto";
import { compare } from "@blossm/crypt";
import { badRequest, conflict, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  compare,
  badRequestError: badRequest,
  conflictError: conflict,
  invalidArgumentError: invalidArgument,
};
