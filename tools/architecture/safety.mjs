// What may not appear in the architecture site: anything that reads as a
// credential, an address of a person, a machine or a wallet, or a place in
// this computer. A match fails the build. Nothing is redacted, because source
// that is shown has to be the source.

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "holds a private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "holds what reads as a signed token"],
  // A scoped package name such as "@blossm/errors" has nothing before the @.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/, "holds an email or service account address"],
  [/\bgserviceaccount\b/, "names a service account"],
  // A template such as `http://${host}` names no host and is allowed.
  [/\bhttps?:\/\/[A-Za-z0-9]/, "holds a concrete URL"],
  [/\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|redis|amqp):\/\/[A-Za-z0-9]/, "holds a connection string"],
  [/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/, "holds an IP address"],
  [/\b0x[0-9a-fA-F]{40}\b/, "holds a blockchain address"],
  [/(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[A-Za-z0-9._-]+/, "holds a path on someone's computer"],
  [/\b(?:runtimeServiceAccounts|buildServiceAccounts)\b/, "holds a service account setting"],
];

// Why `text` cannot be shown, or undefined when it can.
export const unsafe = (text) => {
  for (const [pattern, reason] of RULES) {
    const found = pattern.exec(text);
    if (found) {
      const line = text.slice(0, found.index).split("\n").length;
      return `line ${line} ${reason}`;
    }
  }
};
