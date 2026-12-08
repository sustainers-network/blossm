import { createHash } from "node:crypto";
import { compare } from "@blossm/crypt";
import { badRequest, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  compare,
  badRequestError: badRequest,
  invalidArgumentError: invalidArgument,
};
