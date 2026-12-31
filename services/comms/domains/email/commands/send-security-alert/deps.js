import nodemailer from "nodemailer";
import gcpSecret from "@blossm/gcp-secret";
import gcpKms from "@blossm/gcp-kms";
import { badRequest } from "@blossm/errors";

export default {
  nodemailer,
  secret: gcpSecret.get,
  decrypt: gcpKms.decrypt,
  badRequestError: badRequest,
};
