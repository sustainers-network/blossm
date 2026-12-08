import { isDeepStrictEqual } from "node:util";
import { badRequest } from "@blossm/errors";

export default {
  isDeepStrictEqual,
  badRequestError: badRequest,
};
