
import deps from "./deps.js";

// Wrong answers a challenge takes before it stops, as `challenge.answer`
// counts them: a copy, since a command's build holds only its own files.
const maxFailedAttempts = 5;

// A root worked out from what it is the root of, as `account.register` works
// out an account's from its username: a copy, for the same reason. Shaped as
// a version 4 UUID, which is what a root is checked to be.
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

// Whether a challenge can no longer sign anyone in: it ended in a refusal,
// or it was never answered and has expired or been answered wrong too many
// times. One that was answered and is not finished, or that finished well,
// is picked up where it is.
const spent = ({ answered, outcome, expires, attempts = 0 }) =>
  answered
    ? outcome != undefined && outcome != "completed"
    : !(Date.parse(expires) > Date.now()) || attempts >= maxFailedAttempts;

// Makes the challenge for the second proof of a sign-in, or picks it up.
//
// `options.proof` is the root of the first proof, in the challenge store: a
// challenge whose code was answered, or a session's password found right. It
// ended as `next-factor`, gave the session nothing, and holds how the second
// proof is answered and everything the sign-in is to write and give. The
// second challenge is on a root worked out from the session, that proof and
// the number of its event, so asking again for the same proof finds the same
// challenge: one code is mailed for it, however often it is asked for.
//
// Called by `challenge.answer` and `challenge.password` only, and on no
// gateway.
export default async ({
  context,
  options: { proof } = {},
  aggregateFn,
  commandFn,
}) => {
  const first = proof && (await aggregateFn(proof, { notFoundThrows: false }));
  const {
    required,
    factorAccount,
    upgrade,
    events,
    groupTransfers,
    claims,
    answerNumber,
    authenticationNumber,
  } = first?.state || {};
  const number = answerNumber ?? authenticationNumber;
  if (number == undefined || !required)
    throw deps.badRequestError.message("This proof asks for nothing more.");

  const { method } = required;
  const root = rootFor([
    "challenge.factor",
    context.session.root,
    proof,
    number,
    method,
  ]);

  const made = await aggregateFn(root, { notFoundThrows: false });

  // Said so that the first proof's command can tell it from any other
  // refusal: a password is then proved again, and gets a new challenge.
  if (made && spent(made.state))
    throw deps.invalidArgumentError.message(
      "This sign-in ran out. Start it again.",
      { info: { reason: "factor-spent" } }
    );

  // A challenge that is not there yet is counted before it is made, for the
  // caller together with the account whose second proof it asks for, by
  // `challenge.requests`, which refuses it when that count is full. One
  // that is there is picked up, and counted no second time.
  //
  // A first proof found right is not counted against whoever sent it, so
  // without this someone who has an account's password, or its mailbox,
  // could start as many second challenges as they liked, with five tries at
  // the second proof on each. Each one made stays counted unless it is
  // answered right: whoever finishes signing in uses up nothing.
  //
  // It is counted under the challenge's own root. Two requests for one
  // proof at one moment are counted once, and one sent again after the
  // challenge could not be made finds its count there and adds none.
  const flow =
    !made &&
    (
      await commandFn({
        domain: "challenge",
        name: "requests",
        options: {
          operation: "reserve",
          kind: "factor",
          identity: (factorAccount ?? upgrade.account).root,
          requestId: root,
        },
      })
    ).body.reservation;

  // A code is mailed to the address the account has, which is kept encrypted
  // and read here for the one use of handing it to the command that mails.
  const email =
    !made &&
    method == "email" &&
    (await deps.decrypt({
      message: (await aggregateFn(upgrade.account.root, { domain: "account" }))
        .state.emailEncrypted,
      key: "address",
      ring: "email",
      location: "global",
      project: process.env.GCP_PROJECT,
    }));

  // The command that makes challenges makes this one, on the root worked out
  // above, with what the first proof carried. Its claims are the first
  // proof's: the token the sign-in ends with is signed with them.
  //
  // A number it writes at can be taken at the same moment: the challenge's
  // own, by another request for the same proof, or the number of a count of
  // codes asked for. It is asked again until it answers. Once the challenge
  // is there nothing is written, so nothing can be taken, and each count
  // that was taken is one more counted, so the limit on codes ends the
  // tries.
  for (;;)
    try {
      const {
        body: {
          _tokens,
          receipt: { challenge },
        },
        statusCode,
      } = await commandFn({
        name: "issue",
        domain: "challenge",
        payload: email ? { email } : {},
        ...(claims && { claims }),
        options: {
          root,
          method,
          // The account a code of an authenticator app is checked against,
          // whatever the sign-in gives the session.
          ...(factorAccount && { account: factorAccount }),
          // Where this challenge was counted, when it was: kept on it so
          // that a right answer takes the count back.
          ...(flow && { flow }),
          ...(upgrade && { upgrade }),
          ...(events?.length && { events }),
          ...(groupTransfers?.length && { groupTransfers }),
        },
      });

      return {
        response: { receipt: { challenge }, required: { method } },
        statusCode,
        tokens: _tokens,
      };
    } catch (error) {
      if (error.statusCode != 412) throw error;
    }
};
