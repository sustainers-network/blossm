import gcpKms from "@blossm/gcp-kms";
import { resourceNotFound } from "@blossm/errors";

export default {
  publicKey: gcpKms.publicKey,
  notFoundError: resourceNotFound,
};
