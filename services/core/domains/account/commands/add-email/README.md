# Add Email Command

Asks for an email to be added to a username account. The address is added
only once the code mailed to it is answered.

## Usage

The command can be called via the account command gateway at:
`c.account.core.{network}/add-email`

## Requirements

- The request must be made with a valid token that contains an `account` context. No role or permission is needed: the command only ever acts on the account in the caller's own token.
- The account must have a username, and its setup must have finished. An account registered with an email is that email's already.
- The account must have no email yet. An account keeps the address it has: changing or removing one is not supported.
- No other account may have the address.

## Payload

```json
{
  "email": "person@example.com"
}
```

## Response

### Success (202)

A code was mailed to the address. The `challenge` cookie is set, and the code
is answered at `c.challenge.core.{network}/answer`, which answers 202 once
the address is the account's.

```json
{
  "receipt": {
    "challenge": {
      "root": "challenge-root",
      "service": "core",
      "network": "network-name"
    }
  }
}
```

### Success (204)

The account already has this address. Nothing is mailed.

### Error

- 400 `reason: no-username`: the account has no username.
- 409 `reason: registering`: the account is still being set up.
- 409 `reason: account-has-email`: the account already has another address.
- 409 `reason: email-unavailable`: another account has the address. The answer never repeats the address.
- 409 `reason: requests`: more than five addresses were asked about in 15 minutes, by this account or from this caller's address, or too many codes were asked for one address, as `challenge.issue` counts them. The refusal is the same whether or not the address is anyone's.

Answering the code can still be refused, with 409:

- `reason: email-unavailable`: another account was given the address after the code was sent.
- `reason: stale-account`: the account changed after the code was sent, by a new password or another address. Ask for a new code.

## Events

Of its own, only `request` on two counts in the account store, one for the
caller's address and one for the account, each with a time and an id and
nothing else. They are written before the answer says whether the address
is anyone's. The address the account already has, and an account that has
another, are answered without being counted.

It has the challenge carry two events for the
account store, written together by `challenge.answer` once the code is
answered, or not at all:

- `claim-email` on a root worked out from the address's HMAC, numbered 0, with the HMAC and the account's reference.
- `set-email` on the account's root, numbered as its next event, with the address encrypted with the `email/address` key and the claim's reference.

## Security

- The address is stored only encrypted or as its HMAC. It is in no event, step, notice, log or error as it was sent.
- A signed-in username account can learn whether an address has an account, by asking to add it, five times in 15 minutes. The answer does not say which account.
- An address added to an account signs in to it with a mailed code, and can replace its password through `recover-password`. Whoever controls the mailbox controls the account.
