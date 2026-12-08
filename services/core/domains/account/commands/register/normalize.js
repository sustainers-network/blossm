export default (payload) => ({
  username: payload.username.toLowerCase(),
  password: payload.password,
});
