import { isDeepStrictEqual } from "node:util";
import { badRequest, conflict } from "@blossm/errors";

export default {
  isDeepStrictEqual,
  badRequestError: badRequest,
  conflictError: conflict,
};
