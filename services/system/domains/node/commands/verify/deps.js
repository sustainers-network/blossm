import { resolveTxt } from "node:dns/promises";
import { string as stringDate } from "@blossm/datetime";
import { badRequest } from "@blossm/errors";

export default {
  resolveTxt,
  stringDate,
  badRequestError: badRequest,
};
