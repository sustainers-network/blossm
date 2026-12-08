import deps from "./deps.js";

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, since a command's build holds
// only its own files. Shaped as a version 4 UUID, which is what a root is
// checked to be.
const rootFor = (parts) => {
  const hash = deps.createHash("sha256").update(JSON.stringify(parts)).digest();
  hash[6] = (hash[6] & 0x0f) | 0x40;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
};

// Asks for an email to be added to the username account in the caller's
// token. Nothing is added here: a code is mailed to the address, and the
// events that add it are written by `challenge.answer` once that code is
// answered.
export default async ({
  payload,
  context,
  commandFn,
  aggregateFn,
  queryAggregatesFn,
}) => {
  const account = await aggregateFn(context.account.root);

  // An account registered with an email is that email's already.
  if (!account.state.username)
    throw deps.badRequestError.message("This account has no username.", {
      info: { reason: "no-username" },
    });

  // An account whose setup has not finished is not changed: its next event
  // is not this command's to have written.
  if (account.state.outcome != "registered")
    throw deps.conflictError.message("This account is still being set up.", {
      info: { reason: "registering" },
    });

  // The address is known by its HMAC, as `session.save` knows it.
  const emailHmac = await deps.hmacCreate({
    secret: await deps.secret("email-hmac-key"),
    message: payload.email,
  });

  // What has the address: an account registered with it, or the claim of a
  // username account it was added to. Each names its account.
  const [held] = await queryAggregatesFn({
    domain: "account",
    queryPairs: [{ key: "emailHmac", value: emailHmac }],
  });

  // This account has it already: there is nothing to do. An account stored
  // before it named itself has no `account`: what holds the address is then
  // the account. `session.save` reads it the same.
  const holder = held && (held.state.account?.root ?? held.root);
  if (holder == account.root) return;

  // An account has one address, and keeps it. This comes before the answer
  // below, so an account that has an address is told nothing about another.
  if (account.state.emailClaim)
    throw deps.conflictError.message("This account already has an email.", {
      info: { reason: "account-has-email" },
    });

  // Never said with the address.
  if (held)
    throw deps.conflictError.message("This email isn't available.", {
      info: { reason: "email-unavailable" },
    });

  const reference = (root) => ({
    root,
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  });
  // An email has one claim, on a root worked out from its HMAC, as
  // `session.save` works out the root of an account registered with it.
  const claimRoot = rootFor(["account.identity", "email", emailHmac]);

  // The address is kept encrypted, as an account registered with one keeps
  // it.
  const emailEncrypted = await deps.encrypt({
    message: payload.email,
    key: "address",
    ring: "email",
    location: "global",
    project: process.env.GCP_PROJECT,
    format: "base64",
  });

  const {
    body: {
      _tokens,
      receipt: { challenge },
    },
    statusCode,
  } = await commandFn({
    name: "issue",
    domain: "challenge",
    payload: { email: payload.email },
    options: {
      // Written together once the code is answered, to one store, both
      // numbered: the claim as its root's first event, so of two accounts
      // that answer for one address one is refused, and the address as the
      // account's next event from now, so of two addresses answered for one
      // account one is refused. A refused step writes neither.
      events: [
        {
          domain: "account",
          service: process.env.SERVICE,
          action: "claim-email",
          root: claimRoot,
          correctNumber: 0,
          payload: { emailHmac, account: account.state.account },
        },
        {
          domain: "account",
          service: process.env.SERVICE,
          action: "set-email",
          root: account.root,
          correctNumber: account.lastEventNumber + 1,
          payload: { emailEncrypted, emailClaim: reference(claimRoot) },
        },
      ],
    },
  });

  return {
    response: { receipt: { challenge } },
    statusCode,
    tokens: _tokens,
  };
};
