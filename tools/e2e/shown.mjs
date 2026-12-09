// What a failed step prints of an answer. An answer may carry something that
// is given once or that signs someone in: a secret, a token, a cookie, a
// password, a code, or an address that holds one. None of it is printed; the
// status, the error's name and message and the roots are.
const NAMED = /secret|token|cookie|password|uri|recovery/i;

// The names an error of this network is answered with, as `@blossm/errors`
// makes them. A `code` is shown only when it is one of these: any other
// value under that name may be a code to sign in with, or a secret that
// happens to be all letters.
const ERRORS = [
  "BadRequest",
  "Unauthorized",
  "InvalidCredentials",
  "Forbidden",
  "ResourceNotFound",
  "Conflict",
  "PreconditionFailed",
  "InvalidArgument",
  "InternalServer",
];
export const errorName = (code) => (ERRORS.includes(code) ? code : undefined);

const hidden = (key, value) =>
  NAMED.test(key) ||
  (/^codes?$/i.test(key) && !errorName(value)) ||
  (typeof value == "string" && /^otpauth:/i.test(value));

export const shown = (body) =>
  JSON.stringify(body, (key, value) =>
    hidden(key, value) ? "(not shown)" : value
  )?.slice(0, 300);
