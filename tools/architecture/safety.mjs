// What may not appear in the architecture site. A match fails the build.
// Nothing is redacted, because source that is shown has to be the source.
//
// The page is a view, on the owner's own computer, of source that is already
// committed. So there are two rules, and the line between them is deliberate:
//
// - Inside a shown source file, which is only ever a file git tracks:
//   credential material is refused (`unsafe`): private keys, signed tokens,
//   connection strings, email and service account addresses, IP addresses,
//   concrete URLs, wallet addresses and paths on someone's computer. The NAME
//   a secret is read by and the host of a vendor are part of the committed
//   code and are shown with it.
// - Everywhere else (components, edges, contracts, behaviour prose, layouts,
//   and the page's own script and style): all of the above is refused, and so
//   are secret names, bare host names, the names of this deployment's cloud
//   resources and absolute paths (`unsafeOutside`).
//
// This is not the rule for a page anyone else can read. Publishing the page
// would need the stricter rule applied to source too, or the source left out.

const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "holds a private key"],
  [
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
    "holds what reads as a signed token",
  ],
  // A scoped package name such as "@blossm/errors" has nothing before the @.
  [
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/,
    "holds an email or service account address",
  ],
  [/\bgserviceaccount\b/, "names a service account"],
  // A template such as `http://${host}` names no host and is allowed.
  [/\bhttps?:\/\/[A-Za-z0-9]/, "holds a concrete URL"],
  [
    /\b(?:postgres(?:ql)?|mongodb(?:\+srv)?|redis|amqp):\/\/[A-Za-z0-9]/,
    "holds a connection string",
  ],
  [/(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/, "holds an IP address"],
  [/\b0x[0-9a-fA-F]{40}\b/, "holds a blockchain address"],
  [
    /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)[A-Za-z0-9._-]+/,
    "holds a path on someone's computer",
  ],
  [
    /\b(?:runtimeServiceAccounts|buildServiceAccounts)\b/,
    "holds a service account setting",
  ],
];

const OUTSIDE_RULES = [
  // example.com and its like are reserved for examples and name no one. The
  // network's own domain is refused by name, from the model's list.
  [
    /(?<![\w@/.-])(?!example\.(?:com|org|net)\b)(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app)\b(?![\w-])/,
    "holds a host name",
  ],
  [
    /(?<![\w.:<-])\/(?:Users|home|var|etc|tmp|opt|private|usr|root|mnt|workspace)\/[\w.-]/,
    "holds an absolute path",
  ],
];

const first = (text, rules) => {
  for (const [pattern, reason] of rules) {
    const found = pattern.exec(text);
    if (found)
      return `line ${text.slice(0, found.index).split("\n").length} ${reason}`;
  }
};

// Why a source file cannot be shown, or undefined when it can.
export const unsafe = (text) => first(text, RULES);

// Why text that is not a source file cannot be in the page. `denied` lists
// the secret names and cloud resource names to refuse word for word.
export const unsafeOutside = (text, denied = []) => {
  const reason = first(text, [...RULES, ...OUTSIDE_RULES]);
  if (reason) return reason;
  for (const name of denied) {
    const at = text.indexOf(name);
    if (at >= 0)
      return `line ${text.slice(0, at).split("\n").length} holds the name of a secret or of a cloud resource (${name.length} characters, starting "${name.slice(0, 2)}")`;
  }
};
