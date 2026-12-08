import gcpKms from "@blossm/gcp-kms";
import { badRequest, conflict } from "@blossm/errors";

export default {
  decrypt: gcpKms.decrypt,
  badRequestError: badRequest,
  conflictError: conflict,
};
