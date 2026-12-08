# Recover Password Command

Asks for the password of a username account to be replaced, proved by a code
mailed to the email the account has. Every username is answered the same.

## Usage

The command can be called via the account command gateway at:
`c.account.core.{network}/recover-password`

## Requirements

- The request must be made with a valid token that contains a `session` context. No account is needed: this is for someone who cannot sign in.
- The new password must be at least 10 characters and at most 72 bytes long, as `account.register` asks.
- Only an account that was given an email with `add-email` can be recovered. An account with no email is lost with its password.

## Payload

```json
{
  "username": "person_1",
  "newPassword": "new-password-string"
}
```

## Response

### Success (202)

Always, for a username with an account and an email, one with an account and
no email, and one nobody has. The `challenge` cookie is set every time.

```json
{
  "message": "If this account has a recovery email, a code was sent.",
  "receipt": {
    "challenge": {
      "root": "challenge-root",
      "service": "core",
      "network": "network-name"
    }
  }
}
```

When the account has an email, a code is mailed to it and answered at
`c.challenge.core.{network}/answer`. The answer replaces the password, and
for a session with no principal of its own also signs the session in to the
account (202 with `context` and the `access` cookie). A session that already
has a principal is answered 202 with no `context`: it signs in with the
username and the new password, which is where the roles it holds are handed
to the account.

When there is no email to mail, the challenge is stored and nothing is
mailed: every code sent for it is answered as a wrong one.

### Error

- 400 `reason: password_length`: the new password is too short or too long.
- 409 `reason: requests`: too many codes were asked for this username, counted the same whatever the username has.

Answering the code can still be refused, with 409 `reason: stale-account`:
the account changed after the code was sent, by a new password or an added
email. Ask for a new code.

## Events

This command writes none. For an account with an email it has the challenge
carry a `set-password` event for the account, numbered as its next event,
with the bcrypt hash of the new password and nothing else, written by
`challenge.answer` once the code is answered.

## Security

- The new password is hashed with bcrypt before it is put in the challenge. It is in no event, step, notice, log or error as it was sent.
- The address is decrypted here and handed to `challenge.issue`, which mails the code. It is in no event, log or error.
- Whoever controls the mailbox of an account's email can replace its password.
- Replacing a password ends no session.
- The three kinds of username are answered with the same status and body. They are not made to take the same time: see `services/core/RISKS.md` (Account).
