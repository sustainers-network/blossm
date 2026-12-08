import { isIP, isIPv6 } from "node:net";

import deps from "./deps.js";

// Addresses one caller, and one account, can ask about within the window,
// as `account.register` counts registrations. No more than the request
// times the store keeps, see the event store's handlers.
const MAX_REQUESTS = 5;
const REQUEST_WINDOW = 15 * 60 * 1000;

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

// The part of an address that says who is calling, as `challenge.issue` works
// it out: a copy, since a command's build holds only its own files. A host on
// IPv6 is usually handed a whole /64, so its first four groups are what stay
// the same. Anything that isn't one address is no caller at all.
const caller = (ip) => {
  if (!isIP(ip)) return undefined;
  if (!isIPv6(ip)) return ip;
  // Write out the groups that "::" stands for, then keep the first four.
  const [head, tail] = ip.split("::");
  const before = head ? head.split(":") : [];
  const after = tail ? tail.split(":") : [];
  return (
    tail === undefined
      ? before
      : [...before, ...Array(8 - before.length - after.length).fill("0"), ...after]
  )
    .slice(0, 4)
    .join(":");
};

// Counts this request against the caller's address and against the account,
// and refuses it if either limit is reached. Requests with no usable address
// share one count.
//
// The answer that follows says whether an address has an account, so asking
// is what is limited, whatever the address: the refusal is made before that
// answer and says nothing of it. Each count is an aggregate of its own in
// the account store, on a root worked out from what it counts. Both limits
// are checked before anything is written, and both counts are then written
// together, numbered. A write that loses a number to another at the same
// moment is read and checked again, until it is written or a limit is
// reached. Each lost number is one more counted, so the limits end the
// tries.
const countRequest = async ({
  ip,
  account,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  const roots = [
    rootFor(["account.add-email", "caller", caller(ip) ?? ""]),
    rootFor(["account.add-email", "account", account.root]),
  ];

  for (;;) {
    const counts = await Promise.all(
      roots.map((root) => aggregateFn(root, { notFoundThrows: false }))
    );
    for (const count of counts) {
      const recent = (count?.state.requests || []).filter(
        (requested) =>
          Date.now() - new Date(requested).getTime() < REQUEST_WINDOW
      );
      if (recent.length >= MAX_REQUESTS)
        throw deps.invalidArgumentError.message(
          "Too many emails have been asked for. Try again in a few minutes.",
          { info: { reason: "requests" } }
        );
    }

    try {
      await logEventsFn(
        roots.map((root, index) => ({
          root,
          action: "request",
          correctNumber: counts[index] ? counts[index].lastEventNumber + 1 : 0,
          // The id keeps a repeated idempotency key from making two requests
          // look like one event, which the store would drop without counting.
          payload: {
            requested: new Date().toISOString(),
            requestId: generateRootFn(),
          },
        }))
      );
      return;
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
  }
};

// Asks for an email to be added to the username account in the caller's
// token. Nothing is added here: a code is mailed to the address, and the
// events that add it are written by `challenge.answer` once that code is
// answered.
export default async ({
  payload,
  context,
  // The caller's address, when the request came through a gateway.
  ip,
  commandFn,
  aggregateFn,
  queryAggregatesFn,
  logEventsFn,
  generateRootFn,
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

  // From here the answer says whether the address is anyone's, so the
  // request is counted first.
  await countRequest({
    ip,
    account,
    aggregateFn,
    logEventsFn,
    generateRootFn,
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
      // What the mail says the code is for.
      purpose: "add-email",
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
