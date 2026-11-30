# Known risks in the system service

Things this service knowingly leaves open, and why. Each entry says what could
happen, who could cause it, and what would have to change for it to matter.
Add to this file whenever a fix leaves something behind; remove an entry when
it is closed.

## Updates

- **The `updates.channel` fact takes only plain names.** A context, view name
  or key must be letters, digits, `-` and `_`. A view keyed by something with
  a dot or a colon in it could not be subscribed to. Root ids and the names in
  this repository hold neither.
