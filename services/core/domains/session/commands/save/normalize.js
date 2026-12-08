// Each field is passed on only if it was sent, so that the command can tell
// which way of signing in was asked for.
const lowercase = (text) => (typeof text == "string" ? text.toLowerCase() : text);

export default (payload) => ({
  ...(payload.email !== undefined && { email: lowercase(payload.email) }),
  ...(payload.username !== undefined && {
    username: lowercase(payload.username),
  }),
  ...(payload.password !== undefined && { password: payload.password }),
});
