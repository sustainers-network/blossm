import { createHash } from "node:crypto";
import uuid from "@blossm/uuid";
import { hash } from "@blossm/crypt";
import { badRequest, conflict, invalidArgument } from "@blossm/errors";

export default {
  uuid,
  createHash,
  hash,
  badRequestError: badRequest,
  conflictError: conflict,
  invalidArgumentError: invalidArgument,
};
