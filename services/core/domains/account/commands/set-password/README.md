# Set Password Command

Replaces the password of a username account.

## Usage

The command can be called via the account command gateway at:
`c.account.core.{network}/set-password`

## Requirements

- The request must be made with a valid token that contains an `account` context. No role or permission is needed: the command only ever acts on the account in the caller's own token.
- The account must have a username, and its setup must have finished. An account that signs in with an email has no password.
- The password must be at least 10 characters and at most 72 bytes long, as `account.register` asks.
- The current password is not asked for. The session is the proof.

## Payload

```json
{
  "password": "new-password-string"
}
```

## Response

### Success (202)
```json
{
  "receipt": {
    "account": {
      "root": "account-root",
      "service": "core",
      "network": "network-name"
    }
  }
}
```

### Error

- 400 `reason: password_length`: the password is too short or too long.
- 400 `reason: no-username`: the account has no username.
- 409 `reason: registering`: the account is still being set up.
- 412: the account changed between being read and being written, for one by another replacement at the same moment. Send again.

## Events

When successful, this command emits a `set-password` event to the account event store, numbered as the account's next event, with the bcrypt hash of the password in the payload and nothing else.

## Security

- The password is hashed with bcrypt before being stored, in an event store whose blocks are not public. It is in no event, log or error as it was sent.
- The command acts only on the account in the caller's token.
- Whoever holds a session for the account can replace its password without knowing the old one. Treat a stolen session as a stolen account.
- Replacing a password ends no session: one signed in before the change stays signed in until it expires or is ended.
