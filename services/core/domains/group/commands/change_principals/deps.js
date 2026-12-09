import { createHash } from "node:crypto";
import uuid from "@blossm/uuid";
import { badRequest, forbidden } from "@blossm/errors";

export default {
  createHash,
  uuid,
  badRequestError: badRequest,
  forbiddenError: forbidden,
};
