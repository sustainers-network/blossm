// Each field is passed on only if it was sent, so that the command can tell
// which way of signing in was asked for.
export default (payload) => ({
  ...(payload.email != undefined && { email: payload.email.toLowerCase() }),
  ...(payload.username != undefined && {
    username: payload.username.toLowerCase(),
  }),
  ...(payload.password != undefined && { password: payload.password }),
});
