// Each field is passed on only if it was sent: a challenge is answered with
// a code or with a password, and the command tells which from the challenge.
export default (payload) => ({
  ...(payload.code !== undefined && { code: payload.code }),
  ...(payload.password !== undefined && { password: payload.password }),
});
