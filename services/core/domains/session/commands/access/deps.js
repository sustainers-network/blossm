import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import { badRequest, forbidden } from "@blossm/errors";

export default {
  createJwt,
  signer: gcpKms.signer,
  badRequestError: badRequest,
  forbiddenError: forbidden,
};
