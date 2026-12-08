import { isIP, isIPv6 } from "node:net";

import deps from "./deps.js";

const rule = "register-username.account.core";

// Accounts one caller can ask for within the window. No more than the
// request times the store keeps, see the event store's handlers.
const MAX_REQUESTS = 5;
const REQUEST_WINDOW = 15 * 60 * 1000;

// Names nobody can register. Some are too short to pass the pattern anyway.
const reserved = [
  "admin",
  "administrator",
  "api",
  "auth",
  "authenticator",
  "blossm",
  "root",
  "security",
  "support",
  "system",
  "www",
];

const digest = (parts) =>
  deps.createHash("sha256").update(JSON.stringify(parts)).digest();

// A root worked out from what it is the root of, so a second write of the
// same thing lands on the same root, where the store refuses it. Shaped as a
// version 4 UUID, which is what a root is checked to be.
const rootFor = (parts) => {
  const hash = digest(parts);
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

// What an account keeps of the session that registered it: enough to know
// that session again, and nothing that names it.
const hashOf = ({ root, service, network }) =>
  digest([network, service, root]).toString("hex");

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

// Counts this registration against the caller's address, and refuses it if
// the limit is reached. Requests with no usable address share one count.
//
// The count is an aggregate of its own in the account store, on a root worked
// out from the address. The limit is checked before anything is written, and
// the count is then written, numbered, before a password is hashed or a
// username claimed. So a refused request counts nowhere and claims nothing.
// A count that loses its number to another at the same moment is read and
// checked again, until it is written or the limit is reached. Each lost
// number is one more counted, so the limit ends the tries.
const countRequest = async ({ ip, aggregateFn, logEventsFn, generateRootFn }) => {
  const root = rootFor(["account.register", "caller", caller(ip) ?? ""]);

  for (;;) {
    const count = await aggregateFn(root, { notFoundThrows: false });
    const recent = (count?.state.requests || []).filter(
      (requested) => Date.now() - new Date(requested).getTime() < REQUEST_WINDOW
    );
    if (recent.length >= MAX_REQUESTS)
      throw deps.invalidArgumentError.message(
        "Too many accounts have been asked for. Try again in a few minutes.",
        { info: { reason: "requests" } }
      );

    try {
      await logEventsFn([
        {
          root,
          action: "request",
          correctNumber: count ? count.lastEventNumber + 1 : 0,
          // The id keeps a repeated idempotency key from making two requests
          // look like one event, which the store would drop without counting.
          payload: {
            requested: new Date().toISOString(),
            requestId: generateRootFn(),
          },
        },
      ]);
      return;
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
  }
};

const unavailable = () =>
  deps.conflictError.message("This username isn't available.", {
    info: { reason: "username-unavailable" },
  });

const hasAccount = () =>
  deps.conflictError.message("This session already has an account.", {
    info: { reason: "session-has-account" },
  });

// Run because an account's `register-username` event was saved: by the request
// that saved it, before it answers, and by that event's notice until the work
// is stored as done. `operation.source` is the stored event and `operation.id`
// its hash. Everything written is taken from that event, so a second run
// writes the same. No token is signed here: a notice has nobody to hand one
// to.
const setUp = async ({ operation: { id, source }, commandFn, logEventsFn }) => {
  const { account, principal } = source.payload;
  const subject = { ...account, domain: "account" };

  // The principal is made the account's admin and the account its subject,
  // both written together.
  await logEventsFn(
    [
      {
        domain: "principal",
        service: principal.service,
        action: "add-roles",
        root: principal.root,
        payload: { roles: [{ id: "AccountAdmin", subject }] },
      },
      {
        domain: "principal",
        service: principal.service,
        action: "set-subject",
        root: principal.root,
        payload: { subject },
      },
    ],
    { step: "principal-setup" }
  );

  // Writes the account and its principal to the session that registered. It
  // signs nothing. A session that ended before it was given them, or that
  // was given another account in the meantime, is refused on every try, so
  // the account is finished without it: left unfinished, its username could
  // never be used by anyone. The account is then signed in to with its
  // password, from another session.
  try {
    await commandFn({
      domain: "session",
      name: "upgrade",
      payload: { account, principal },
      step: "session-upgrade",
    });
  } catch (error) {
    if (
      !["session-terminated", "session-has-account"].includes(
        error.publicInfo?.reason
      )
    )
      throw error;
  }

  return {
    events: [
      {
        action: "complete",
        root: source.headers.root,
        correctNumber: source.headers.number + 1,
        // References only. The outcome says the account is registered, and
        // not whether its session was given it: two runs at one moment can
        // differ on that, and both have to write the same completion.
        payload: { source: id, outcome: "registered", account, principal },
      },
    ],
  };
};

export default async ({
  operation,
  payload,
  context,
  // The caller's address, when the request came through a gateway.
  ip,
  // `finish` is for the command that signs in with a password, once it has
  // found this account's password right and its setup unfinished: the setup
  // is finished, and nothing is registered, counted or signed. A gateway
  // passes on no options, so no request from outside can ask for it.
  options: { finish } = {},
  commandFn,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  if (operation) return setUp({ operation, commandFn, logEventsFn });

  const { username, password } = payload;

  // 5 to 30 letters, digits, `-` and `_`, starting with a letter or a digit.
  // normalize.js has lowercased it.
  if (!/^[a-z0-9][a-z0-9_-]{4,29}$/.test(username))
    throw deps.invalidArgumentError.message(
      "A username is 5 to 30 letters, digits, - or _, and starts with a letter or digit.",
      { info: { reason: "username-invalid" } }
    );

  // At least 10 characters. bcrypt reads only the first 72 bytes, so a longer
  // password would be silently cut short.
  if ([...password].length < 10 || Buffer.byteLength(password) > 72)
    throw deps.badRequestError.message(
      "A password must be at least 10 characters and at most 72 bytes long.",
      { info: { reason: "password_length" } }
    );

  if (reserved.includes(username)) throw unavailable();

  // A username has one account, and a session registers one username. Each
  // is a root of its own, worked out from the username and from the session.
  // The session's claim knows only of registrations here. It keeps a session
  // from taking a second username; what keeps a session to one account,
  // however it came by it, is `session.upgrade`.
  const initiator = hashOf(context.session);
  const accountRoot = rootFor(["account.identity", "username", username]);
  const claimRoot = rootFor(["account.identity", "session", initiator]);

  // What a registered account is answered with, the first time and every time
  // it is asked for again. It runs once the work above is stored as done,
  // whoever did it, and `completion` is that stored `complete` event.
  const thenFn = async ({ completion }) => {
    const { account, principal } = completion.payload;

    // Sign a token for the session as it is now stored. Nothing is written,
    // so asking again signs another for the same session and expiry.
    const {
      body: { _tokens, context: newContext },
    } = await commandFn({
      domain: "session",
      name: "access",
      context: { ...context, account, principal },
    });

    return {
      response: { receipt: { account, principal }, context: newContext },
      tokens: _tokens,
    };
  };

  // What is answered once the account's `register-username` is stored,
  // whoever stored it: the work above is finished for that event if it was
  // not, and `thenFn` answers from its completion.
  const registered = {
    afterCommit: { rule, event: { root: accountRoot, number: 0 } },
    statusCode: 202,
    thenFn,
  };

  if (finish) return { afterCommit: registered.afterCommit };

  // What is there already for this username and this session. Registering
  // again is answered with the account that is there, to the session it was
  // registered from, which may never have got the token that names it. The
  // password is not asked about: the session is the proof. Anyone else is
  // told the username is taken. A session that registered another username
  // is refused, whatever its token says of it. Answers nothing when both
  // are free.
  const standing = async () => {
    const [account, claim] = await Promise.all(
      [accountRoot, claimRoot].map((root) =>
        aggregateFn(root, { notFoundThrows: false })
      )
    );
    if (account) {
      if (account.state.initiator != initiator) throw unavailable();
      return registered;
    }
    if (claim) throw hasAccount();
  };

  const found = await standing();
  if (found) return found;

  // A session that has a principal keeps it, as when it is saved to an email.
  // One whose principal is already an account's, by a sign-in with an email
  // say, can't become another's. This reads the token, so a token from
  // before that sign-in is not refused here: it claims the username, and
  // `session.upgrade` then refuses to give that session the account.
  if (context.principal) {
    const { state } = await aggregateFn(context.principal.root, {
      domain: "principal",
      service: context.principal.service,
      network: context.principal.network,
    });
    if (state.subject) throw hasAccount();
  }

  const reference = (root) => ({
    root,
    service: process.env.SERVICE,
    network: process.env.NETWORK,
  });

  await countRequest({ ip, aggregateFn, logEventsFn, generateRootFn });

  const hash = await deps.hash(password);

  try {
    // The account, written before any of the work above. It is the claim on
    // the username and names everything that work needs. The password is
    // kept only as its hash. The session's claim is written with it, to the
    // same store in one transaction: when either number is taken, neither
    // event is stored. Written here and not handed back to be written, so
    // that a refused number can be answered below.
    await logEventsFn([
      {
        action: "register-username",
        root: accountRoot,
        payload: {
          username,
          password: hash,
          account: reference(accountRoot),
          principal: context.principal || reference(deps.uuid()),
          initiator,
        },
        correctNumber: 0,
      },
      {
        action: "claim-session",
        root: claimRoot,
        payload: { account: reference(accountRoot) },
        correctNumber: 0,
      },
    ]);
  } catch (error) {
    if (error.statusCode != 412) throw error;
    // Another registration wrote this username's account, or this session's
    // claim, between the read above and this write: the same session asking
    // twice at one moment, or another. It made its own hash and principal,
    // and those are the account's. This caller is answered as it would be
    // had it asked a moment later.
    const winner = await standing();
    if (!winner) throw error;
    return winner;
  }

  return registered;
};
