import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import gcpKms from "@blossm/gcp-kms";
import { badRequest, invalidArgument } from "@blossm/errors";

export default {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
  decrypt: gcpKms.decrypt,
  badRequestError: badRequest,
  invalidArgumentError: invalidArgument,
};
