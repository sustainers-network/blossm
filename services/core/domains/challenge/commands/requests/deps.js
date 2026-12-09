import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { badRequest, internalServer, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  pause,
  badRequestError: badRequest,
  internalServerError: internalServer,
  invalidArgumentError: invalidArgument,
};
