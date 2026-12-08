export default (payload) => ({
  username: payload.username.toLowerCase(),
  newPassword: payload.newPassword,
});
