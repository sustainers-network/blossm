// What a failed step prints of an answer. An answer may carry something that
// is given once or that signs someone in: a secret, a token, a cookie, a
// password, a code, or an address that holds one. None of it is printed; the
// status, the error's name and message and the roots are.
const NAMED = /secret|token|cookie|password|uri|recovery/i;
const hidden = (key, value) =>
  NAMED.test(key) ||
  // An error's code is its name, a word; any other code is one to sign in with.
  (/^codes?$/i.test(key) &&
    !(typeof value == "string" && /^[A-Za-z]+$/.test(value))) ||
  (typeof value == "string" && /^otpauth:/i.test(value));

export const shown = (body) =>
  JSON.stringify(body, (key, value) =>
    hidden(key, value) ? "(not shown)" : value
  )?.slice(0, 300);
