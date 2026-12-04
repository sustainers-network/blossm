# Send auth code

Emails a sign-in code and records that it was sent. The recipient's address is
stored encrypted with the `email/address` key. The subject and message carry
the code and are not stored.

## Deployed

Mail goes over SMTP with TLS on port 465, through the relay named in
`blossm.yaml` under `env`:

| Variable | Meaning |
| --- | --- |
| `SMTP_HOST` | The relay. |
| `SMTP_USER` | The account the service signs in to the relay as. |
| `SMTP_FROM_DOMAIN` | The domain mail is sent from, as `<from>@<domain>`. A relay only takes mail for its own domains. |

The account's password is the secret `smtp-password`.

Development uses Google Workspace's SMTP relay, `smtp-relay.gmail.com`, set in
the Admin console to require SMTP authentication and TLS and to accept only
addresses in the organisation's domains. The password is an app password of
`SMTP_USER`. The relay has daily sending limits per user and per organisation
and is meant for low volume. Any other SMTP provider is a change to these three
values and the secret.

Not verified: that the deployed service can reach port 465. See
`services/comms/RISKS.md`.

## In a build

With `NODE_ENV=local` the command sends to a throwaway Ethereal test account
and needs no configuration or secret.
