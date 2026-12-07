import { create as createJwt } from "@blossm/jwt";
import gcpKms from "@blossm/gcp-kms";
import { fineTimestamp, stringFromDate } from "@blossm/datetime";

export default {
  createJwt,
  signer: gcpKms.signer,
  fineTimestamp,
  stringFromDate,
};
