import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import uuid from "@blossm/uuid";
import { string as stringDate } from "@blossm/datetime";
import { forbidden } from "@blossm/errors";

export default {
  createJwt,
  signer: gcpKms.signer,
  uuid,
  stringDate,
  forbiddenError: forbidden,
};
