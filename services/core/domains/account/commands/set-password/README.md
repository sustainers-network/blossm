# Set Password Command

Replaces the password of a username account.

## Usage

The command can be called via the account command gateway at:
`c.account.core.{network}/set-password`

## Requirements

- The request must be made with a valid token that contains an `account` context. No role or permission is needed: the command only ever acts on the account in the caller's own token.
- The account must have a username, and its setup must have finished. An account that signs in with an email has no password.
- The password must be at least 10 characters and at most 72 bytes long, as `account.register` asks.
- The current password must be sent and match the account's stored password (rate-limited to 5 tries in 15 minutes per account). A forgotten password is replaced through `account.recover-password`.

## Payload

```json
{
  "currentPassword": "current-password-string",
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
- 400 `reason: password`: the current password is wrong or longer than 72 bytes.
- 400 `reason: no-username`: the account has no username.
- 409 `reason: registering`: the account is still being set up.
- 409 `reason: requests`: too many current-password attempts in 15 minutes.
- 412: the account changed between being read and being written, for one by another replacement at the same moment. Send again.

## Events

When successful, this command emits a `set-password` event to the account event store, numbered as the account's next event, with the bcrypt hash of the password in the payload and nothing else.

## Security

- The password is hashed with bcrypt before being stored, in an event store whose blocks are not public. It is in no event, log or error as it was sent.
- The command acts only on the account in the caller's token.
- The command acts only on the account in the caller's token and requires proving the current password beside the session.
- Replacing a password ends no session: one signed in before the change stays signed in until it expires or is ended.
