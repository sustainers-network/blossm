import { createHash } from "node:crypto";
import uuid from "@blossm/uuid";
import { badRequest, conflict, forbidden } from "@blossm/errors";

export default {
  uuid,
  createHash,
  conflictError: conflict,
  badRequestError: badRequest,
  forbiddenError: forbidden,
};
