// The email is passed on only if one was sent: a challenge with none is
// mailed to nobody.
export default (payload) => ({
  ...(payload.email !== undefined && { email: payload.email.toLowerCase() }),
});
