import {
  MILLISECONDS_IN_HOUR,
  SECONDS_IN_MINUTE,
} from "@blossm/duration-consts";

import { isIP, isIPv6 } from "node:net";
import { domainToASCII } from "node:url";

import deps from "./deps.js";

const ONE_HOUR = MILLISECONDS_IN_HOUR;
const THREE_MINUTES = 3 * SECONDS_IN_MINUTE;
const CODE_LENGTH = 6;
// Challenges one caller can request for one email within the window.
const MAX_REQUESTS = 5;
// Challenges one email can be sent within the window, whoever asks. No more
// than the request times the store keeps, see the event store's handlers.
const MAX_EMAIL_REQUESTS = 20;
const REQUEST_WINDOW = 15 * SECONDS_IN_MINUTE * 1000;

// What is mailed with a code, by what the challenge is for: the subject, and
// the line that says what answering the code does. The mail names no
// account, username or address: whoever reads it is told what the code
// does, and nothing else about who asked.
const mails = {
  "sign-in": ({ code, network }) => ({
    subject: `Your sign-in code for ${network}`,
    line: `${code} is your code to sign in to ${network}.`,
  }),
  "recover-password": ({ code, network }) => ({
    subject: `Your password reset code for ${network}`,
    line: `${code} is your code to replace the password of your account on ${network}.`,
  }),
  "add-email": ({ code, network }) => ({
    subject: `Your code to add this email to an account on ${network}`,
    line: `${code} is your code to make this email address the recovery and sign-in address of an account on ${network}.`,
  }),
  "email-factor": ({ code, network }) => ({
    subject: `Your code to turn on two-step sign-in for ${network}`,
    line: `${code} is your code to turn on two-step sign-in for your account on ${network}: a password and a code sent to this email address.`,
  }),
};

// The part of an address that says who is calling. A host on IPv6 is usually
// handed a whole /64, so it has no end of addresses: its first four groups are
// what stay the same.
//
// Anything that isn't one address is no caller at all. A gateway that passes
// on a forwarding header as it came would otherwise let a caller be someone
// new on every request, just by writing something new in front.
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

// Counts this request, and refuses it if a limit is reached.
//
// The tight limit is on the caller together with the email, so one caller
// can't use up an email's allowance and lock its owner out. The email alone
// has a looser limit that bounds codes sent from many callers at once. A
// request with no usable address is held to the tight limit on the email.
//
// Each count is an aggregate of its own in the challenge store. Every limit is
// checked before anything is written, and the counts are then written
// together, numbered, before anything else happens. So a refused request
// counts nowhere, and requests sent at once compete for one slot: the rest
// fail without a code being sent.
//
// `email` names what is counted: an email, by its HMAC, or the identity the
// caller of this command asked to be counted in its place.
const hex = (value) => Buffer.from(String(value)).toString("hex");
const countRequest = async ({
  email,
  ip,
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  const from = caller(ip);
  const counts = [
    ...(from ? [{ root: `${email}-from-${hex(from)}`, max: MAX_REQUESTS }] : []),
    { root: email, max: from ? MAX_EMAIL_REQUESTS : MAX_REQUESTS },
  ];

  const aggregates = await Promise.all(
    counts.map(({ root }) => aggregateFn(root, { notFoundThrows: false }))
  );

  for (const [index, { max }] of counts.entries()) {
    const aggregate = aggregates[index];
    const recent = ((aggregate && aggregate.state.requests) || []).filter(
      (requested) =>
        Date.now() - new Date(requested).getTime() < REQUEST_WINDOW
    );
    if (recent.length >= max)
      throw deps.invalidArgumentError.message(
        "Too many codes have been requested. Try again in a few minutes.",
        {
          info: { reason: "requests" },
        }
      );
  }

  await logEventsFn(
    counts.map(({ root }, index) => ({
      root,
      action: "request",
      correctNumber: aggregates[index]
        ? aggregates[index].lastEventNumber + 1
        : 0,
      // The id keeps a repeated idempotency key from making two requests look
      // like one event, which the store would drop without counting.
      payload: { requested: deps.stringDate(), requestId: generateRootFn() },
    }))
  );
};

export default async ({
  payload,
  context,
  claims,
  // The caller's address, when the request came through a gateway.
  ip,
  // `events` are any events to submit once the challenge is answered.
  // `upgrade` is an object of properties to add to the context of the
  // access token returned by answering this issued challenge. The caller
  // works both out: this command reads no account. `identity` is what to
  // count the request against in place of the email: a caller that must
  // answer alike whether or not there is an address to mail names one that
  // is there either way. `purpose` is what the code is for, which the mail
  // says: one of the purposes above, a sign-in when none is named. It comes
  // from the command that calls this one, never from a payload.
  //
  // `required` is the second proof to ask for once this challenge is
  // answered, when the account asks for one: the answer then gives the
  // session nothing. `method` is how this challenge is answered: `email`,
  // with the code made and mailed here; `password`, with the password of
  // the account in `upgrade`, for which nothing is made, mailed or counted;
  // or `app`, with a code of the authenticator app of the account in
  // `account`, or one of its recovery codes: nothing is made, mailed or
  // counted for that either, and `challenge.answer` has the command that
  // owns those codes check it. `account` is also named beside a `required`
  // of that method, and is kept for the second challenge; and by a sign-in's
  // mailed code, as the account whose second proof `challenge.answer` reads
  // once the code is right.
  // `root` is the root to make it on, when the caller works one out: a
  // challenge already there is not made again, and only its token is signed.
  // `flow` is where `challenge.issue-factor` counted this challenge as a
  // second proof asked for, kept so that `challenge.answer` can take that
  // back when it is answered right: a root and an id, and nothing else.
  options: {
    events,
    upgrade,
    identity,
    purpose = "sign-in",
    required,
    method = "email",
    account,
    flow,
    root: given,
  } = {},
  aggregateFn,
  logEventsFn,
  generateRootFn,
}) => {
  // The network the person is signing in to: the signed context's, never the
  // payload's. The mail names it and is sent under its name, so it has to be a
  // domain as a browser would write it. Anything else, a quote say, could
  // change who the mail says it is from.
  if (!Object.hasOwn(mails, purpose))
    throw deps.badRequestError.message("A challenge has no such purpose.");

  const network = context.network || process.env.NETWORK;
  if (deps.domain(network, { fn: (domain) => domainToASCII(domain) == domain }))
    throw deps.badRequestError.message(
      "The session's network has to be a domain."
    );

  const made =
    given && (await aggregateFn(given, { notFoundThrows: false }));

  // Create the root for this challenge.
  const root = given ?? generateRootFn();

  // Where the issuer is to look for the challenge.
  const response = {
    receipt: {
      challenge: {
        root,
        service: process.env.SERVICE,
        network: process.env.NETWORK,
      },
    },
  };

  // Create a token that can only access the answer challenge command.
  const tokens = async () => [
    {
      network,
      type: "challenge",
      value: await deps.createJwt({
        options: {
          issuer: `${process.env.DOMAIN}.${process.env.SERVICE}.${process.env.NETWORK}/issue`,
          audience: process.env.NETWORK,
          expiresIn: ONE_HOUR,
        },
        payload: {
          context: {
            ...context,
            // Add a reference to this challenge to the context.
            challenge: {
              method,
              root,
              service: process.env.SERVICE,
              network: process.env.NETWORK,
            },
          },
        },
        // The newest enabled version of the key, named in the token.
        ...(await deps.signer({
          ring: "jwt",
          key: "challenge",
          location: "global",
          project: process.env.GCP_PROJECT,
        })),
      }),
    },
  ];

  // The challenge is there already: its caller is handed a token for it
  // again, and nothing is counted, made or mailed.
  if (made) return { response, statusCode: 202, tokens: await tokens() };

  const mailed = method == "email";

  if (mailed)
    await countRequest({
    email: identity
      ? `identity-${hex(identity)}`
      : `email-${hex(
          // The HMAC of the email.
          await deps.hmacCreate({
            secret: await deps.secret("email-hmac-key"),
            message: payload.email,
          })
        )}`,
    ip,
    aggregateFn,
    logEventsFn,
    generateRootFn,
  });

  // Create a challenge code.
  const code = mailed && deps.randomIntOfLength(CODE_LENGTH);
  const { subject, line } = mails[purpose]({ code, network });

  // The mail is not sent here. What to send is saved in the challenge, readable
  // only with the `email/address` key, and the email command sends it because
  // the challenge was saved. So no code is mailed for a challenge that isn't
  // stored.
  //
  // A challenge with no email is mailed to nobody, and so nobody is sent its
  // code: it is counted, made, stored and answered as any other.
  const [hashedCode, delivery] = await Promise.all([
    mailed && deps.hash(code.toString()),
    mailed &&
      payload.email &&
      deps.encrypt({
      message: JSON.stringify({
        from: "authenticator",
        to: payload.email,
        subject,
        message: [
          line,
          // Why mail from Blossm is about a network that isn't Blossm's own.
          ...(network != process.env.NETWORK
            ? [`${network} uses Blossm for sign-in.`]
            : []),
          "If you didn't ask for this code, ignore this email and don't share the code.",
        ].join("\n\n"),
      }),
      key: "address",
      ring: "email",
      location: "global",
      project: process.env.GCP_PROJECT,
      format: "base64",
    }),
  ]);

  return {
    events: [
      // Issue the challenge.
      {
        action: "issue",
        payload: {
          method,
          ...(hashedCode && { code: hashedCode }),
          ...(delivery && { delivery }),
          ...(required && { required }),
          ...(account && { factorAccount: account }),
          ...(flow && { factorFlow: flow }),
          ...(upgrade && { upgrade }),
          ...(claims && { claims }),
          issued: deps.stringDate(),
          expires: deps.moment().add(THREE_MINUTES, "s").toDate().toISOString(),
          ...(events && { events }),
        },
        correctNumber: 0,
        root,
      },
    ],
    response,
    // Send the token to the requester so they can access the answer command.
    tokens: await tokens(),
  };
};
