import { createHash } from "node:crypto";
import { badRequest, conflict } from "@blossm/errors";

export default {
  createHash,
  badRequestError: badRequest,
  conflictError: conflict,
};
