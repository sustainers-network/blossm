import request from "@blossm/request";
import channelName from "@blossm/channel-name";
import { badRequest } from "@blossm/errors";

export default {
  post: request.post,
  channelName,
  badRequestError: badRequest,
};
