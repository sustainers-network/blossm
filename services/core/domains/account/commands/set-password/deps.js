import { hash } from "@blossm/crypt";
import { badRequest, conflict } from "@blossm/errors";

export default {
  hash,
  badRequestError: badRequest,
  conflictError: conflict,
};
