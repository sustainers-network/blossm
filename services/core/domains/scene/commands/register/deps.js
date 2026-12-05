import { createHash } from "node:crypto";
import uuid from "@blossm/uuid";
import { badRequest, conflict } from "@blossm/errors";

export default {
  uuid,
  createHash,
  conflictError: conflict,
  badRequestError: badRequest,
};
