import { randomBytes } from "node:crypto";
import gcpKms from "@blossm/gcp-kms";
import { conflict } from "@blossm/errors";

export default {
  randomBytes,
  encrypt: gcpKms.encrypt,
  conflictError: conflict,
};
