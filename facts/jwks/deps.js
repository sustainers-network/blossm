import gcpKms from "@blossm/gcp-kms";
import { resourceNotFound } from "@blossm/errors";

export default {
  publicKeys: (...args) => gcpKms.publicKeys(...args),
  notFoundError: resourceNotFound,
};
