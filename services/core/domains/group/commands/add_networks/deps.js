import { forbidden, badRequest } from "@blossm/errors";
import validator from "@blossm/validator";

export default {
  forbiddenError: forbidden,
  badRequestError: badRequest,
  domain: validator.domain,
};
