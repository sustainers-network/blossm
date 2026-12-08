import deps from "./deps.js";

const key = (role) =>
  `${role.id}:${role.subject.root}:${role.subject.domain}:${role.subject.service}:${role.subject.network}`;

const getEventsForPermissionsMerge = async ({
  principal,
  sessionPrincipalAggregate,
  accountRoot,
  aggregateFn,
}) => {
  // Get the aggregate of the principal of the account.
  const principalAggregate = await aggregateFn(principal.root, {
    domain: "principal",
  });

  // Every role the account's principal takes over from the session principal.
  // Group roles are among them: holding a role in a group is being in it, so
  // the account's principal takes the session principal's place in each.
  const handedOver = sessionPrincipalAggregate
    ? sessionPrincipalAggregate.state.roles || []
    : [];

  // The groups the session principal runs. Each lists its admins, so the
  // account's principal takes that place too. A role that has gone since
  // changes the principal's number, which refuses the merge.
  const groupsRun = handedOver
    .filter(
      (role) => role.id == "GroupAdmin" && role.subject.domain == "group"
    )
    .map((role) => role.subject);

  return {
    accountRoot,
    events: [
      // Add any roles that the session principal has that the account's
      // principal doesn't have. The principal event store will remove
      // duplicates. These events only happen once the challenge is answered.
      ...(deps.difference(
        handedOver.map(key),
        (principalAggregate.state.roles || []).map(key)
      ).length
        ? [
            {
              domain: "principal",
              service: process.env.SERVICE,
              action: "add-roles",
              root: principal.root,
              payload: { roles: handedOver },
            },
          ]
        : []),
      // The session principal gives up every role it hands over. Numbered from
      // what the principal was when this was worked out: these events wait
      // for the challenge to be answered, and if the principal has changed by
      // then, this one is refused and none of the others are written.
      ...(handedOver.length
        ? [
            {
              domain: "principal",
              service: process.env.SERVICE,
              action: "remove-roles",
              root: sessionPrincipalAggregate.root,
              correctNumber: sessionPrincipalAggregate.lastEventNumber + 1,
              payload: { roles: handedOver },
            },
          ]
        : []),
      // The session principal gives its place to the account's. The group
      // decides when the event lands whether there is still a place to give.
      ...groupsRun.map((group) => ({
        domain: "group",
        service: group.service,
        network: group.network,
        action: "replace-admins",
        root: group.root,
        payload: { admins: [sessionPrincipalAggregate.root, principal.root] },
      })),
    ],
    principal,
  };
};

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

// The events that hand the roles of the session's own principal to the
// principal of a username's account, the same merge an email sign-in
// carries, or none. Worked out before the password is compared, by reading
// only, and nothing here refuses: whatever is wrong with the username or
// the password is for `challenge.password` to say, in its one way.
const getEventsForUsernameMerge = async ({ username, context, aggregateFn }) => {
  // A session with no principal has nothing to hand over.
  if (!context.principal) return;

  const account = await aggregateFn(
    rootFor(["account.identity", "username", username]),
    { domain: "account", notFoundThrows: false }
  );
  // Nor has it anyone to hand it to: no account, or one whose setup has not
  // given its principal a first role yet.
  if (account?.state.outcome != "registered") return;
  // The session's principal is the account's already.
  if (account.state.principal.root == context.principal.root) return;

  const sessionPrincipalAggregate = await aggregateFn(context.principal.root, {
    domain: "principal",
    service: context.principal.service,
    network: context.principal.network,
    notFoundThrows: false,
  });
  // A principal that is some account's keeps its roles: they are that
  // account's, not the session's own.
  if (!sessionPrincipalAggregate || sessionPrincipalAggregate.state.subject)
    return;

  const { events } = await getEventsForPermissionsMerge({
    principal: account.state.principal,
    accountRoot: account.root,
    sessionPrincipalAggregate,
    aggregateFn,
  });
  return events;
};

const getEventsForAccountRegistering = async ({
  context,
  payload,
  hmacEmail,
  generateRootFn,
}) => {
  // An email has one account, on a root worked out from the address's HMAC.
  // Two sign-ups for one new address both carry this root, numbered 0, and
  // the store keeps the first.
  const accountRoot = rootFor(["account.identity", "email", hmacEmail]);

  // If there is a context principal, use it. Else, create a new principal.
  const principal = context.principal
    ? context.principal
    : {
        root: generateRootFn(),
        service: process.env.SERVICE,
        network: process.env.NETWORK,
      };

  // Encrypt the email.
  const emailEncrypted = await deps.encrypt({
      message: payload.email,
      key: "address",
      ring: "email",
      location: "global",
      project: process.env.GCP_PROJECT,
      format: "base64",
  });

  return {
    accountRoot,
    events: [
      // Register the account.
      {
        action: "register",
        domain: "account",
        service: process.env.SERVICE,
        root: accountRoot,
        correctNumber: 0,
        payload: {
          emailHmac: hmacEmail,
          emailEncrypted,
          account: {
            root: accountRoot,
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          },
          principal,
        },
      },
      // Give the principal the AccountAdmin role over the account.
      {
        action: "add-roles",
        domain: "principal",
        service: process.env.SERVICE,
        root: principal.root,
        payload: {
          roles: [
            {
              id: "AccountAdmin",
              subject: {
                root: accountRoot,
                domain: "account",
                service: process.env.SERVICE,
                network: process.env.NETWORK,
              },
            },
          ],
        },
      },
      {
        action: "set-subject",
        domain: "principal",
        service: principal.service,
        root: principal.root,
        payload: {
          subject: {
            root: accountRoot,
            domain: "account",
            service: process.env.SERVICE,
            network: process.env.NETWORK,
          }
        }
      }
    ],
    principal,
  };
};

export default async ({
  payload,
  context,
  commandFn,
  aggregateFn,
  queryAggregatesFn,
  generateRootFn,
}) => {
  // A session is saved one of two ways: to an email, proved by a code mailed
  // to it, or to a username, proved by its password. Anything else is neither.
  // Which is decided by the fields that were sent, whatever they hold: an
  // empty username beside an email is still both.
  const { email, username, password } = payload;
  const sent = (field) => field !== undefined;
  if (
    [email, username, password].includes(null) ||
    (sent(email) ? sent(username) || sent(password) : !sent(username) || !sent(password))
  )
    throw deps.badRequestError.message(
      "Send an email, or a username and its password.",
      { info: { reason: "sign-in-form" } }
    );

  // The command that owns passwords does all of a password sign-in, and what
  // it answers is passed on as it is. The caller's address goes with the call,
  // and so do the events of a merge, which it writes once the password is
  // found right and before the session is given the account.
  if (sent(username)) {
    const events = await getEventsForUsernameMerge({
      username,
      context,
      aggregateFn,
    });
    // An account that asks for a second proof is not signed in to yet: the
    // answer then names a challenge and how it is answered, `required`, and
    // has a token for answering it and no context.
    const {
      body: { _tokens, receipt, required, context: signedIn },
      statusCode,
    } = await commandFn({
      name: "password",
      domain: "challenge",
      payload: { username, password },
      ...(events?.length && { options: { events } }),
    });
    return {
      response: {
        receipt,
        ...(required && { required }),
        ...(signedIn && { context: signedIn }),
      },
      statusCode,
      tokens: _tokens,
    };
  }

  // Get the encrypted hmac of the email.  
  const hmacEmail = await deps.hmacCreate({
    secret: await deps.secret("email-hmac-key"),
    message: payload.email
  });

  // What the session's principal is the principal of, if anything: an
  // account, for a session that is signed in.
  const sessionPrincipalAggregate =
    context.principal &&
    (await aggregateFn(context.principal.root, {
      domain: "principal",
      service: context.principal.service,
      network: context.principal.network,
    }));
  const { subject } = sessionPrincipalAggregate?.state || {};

  // What has the address: an account registered with it, or the claim of a
  // username account it was added to. Each names its account. A session that
  // has an account is not asked: see below.
  const [held] = subject
    ? []
    : await queryAggregatesFn({
        domain: "account",
        queryPairs: [{ key: "emailHmac", value: hmacEmail }],
      });
  // An account stored before it named itself has no `account`: what holds
  // the address is then the account. `account.add-email` reads it the same.
  const holder = held && (held.state.account?.root ?? held.root);
  const account =
    held &&
    (holder == held.root
      ? held
      : await aggregateFn(holder, { domain: "account" }));

  // A session that has an account keeps it, whatever address it sends, and
  // is answered as any other: with a challenge, one that carries no events
  // and whose upgrade gives the session the account it has. No address is
  // looked up for it, so nothing is said about one: an account is given an
  // address by `account.add-email`.
  // If an account is found, merge the roles given to the principal already in the context
  // to the account's principal.
  // If not found, register a new account and set the principal to be the principal in the context.
  const { events, principal, accountRoot } = subject
    ? { events: [], principal: context.principal, accountRoot: subject.root }
    : account
    ? await getEventsForPermissionsMerge({
        principal: account.state.principal,
        accountRoot: account.root,
        sessionPrincipalAggregate,
        aggregateFn,
      })
    : await getEventsForAccountRegistering({
        context,
        payload,
        hmacEmail,
        generateRootFn,
      });

  // Issue a challenge. If successful, add the account and new principal to the session.
  const {
    body: {
      _tokens,
      receipt: { challenge },
    },
    statusCode,
  } = await commandFn({
    name: "issue",
    domain: "challenge",
    payload: { email },
    options: {
      events,
      // The second proof an account asks for after the code: a code from
      // its authenticator app, or its password. The answered code then
      // gives the session nothing, and what is said before it is answered
      // is the same as for any address.
      ...(account?.state.twoFactor?.enabled &&
        (account.state.twoFactor.method == "app"
          ? {
              required: { method: "app" },
              // The account the app's code is checked against.
              account: {
                root: accountRoot,
                service: process.env.SERVICE,
                network: process.env.NETWORK,
              },
            }
          : { required: { method: "password" } })),
      upgrade: {
        account: {
          root: accountRoot,
          service: process.env.SERVICE,
          network: process.env.NETWORK,
        },
        // The session continues as the account's principal. A session that
        // starts with a principal of its own and is saved to an existing
        // account hands that principal's roles to the account's, so keeping
        // the old one would leave the session holding nothing.
        ...(context.principal?.root != principal.root && { principal }),
      },
    },
  });

  // The same answer whether or not the address had an account: nothing is
  // said about an address before its code is answered.
  return {
    response: { receipt: { challenge } },
    statusCode,
    tokens: _tokens,
  };
};
