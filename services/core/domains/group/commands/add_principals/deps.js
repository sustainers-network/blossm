import uuid from "@blossm/uuid";
import { forbidden, badRequest, conflict } from "@blossm/errors";

export default {
  uuid,
  forbiddenError: forbidden,
  badRequestError: badRequest,
  conflictError: conflict,
};
