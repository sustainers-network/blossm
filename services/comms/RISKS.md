# Known risks in the comms service

Things this service knowingly leaves open, and why. Each entry says what could
happen, who could cause it, and what would have to change for it to matter.
Add to this file whenever a fix leaves something behind; remove an entry when
it is closed.

## Email

- **Sign-in mail depends on one person's mailbox password.** In development
  `send-auth-code` signs in to Google Workspace's SMTP relay with an app
  password of a named user. Whoever holds the `smtp-password` secret can send
  mail as that user, and revoking the app password or removing the user stops
  every sign-in code. A dedicated user, or a provider made for application
  mail, closes it.
- **The relay has daily sending limits.** Per user and per organisation, set by
  Google and shared with that user's other relayed mail. Past them, codes are
  not sent until the next day. It matters once sign-ins approach those limits.
- **Not verified: the deployed service reaching the relay.** Google Cloud
  blocks outbound port 25 and documents nothing for port 465 from Cloud Run. A
  first real send settles it.
