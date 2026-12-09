// The owner's tool that brings another network's node onto this one: it
// signs the owner in, registers a node for the network, proves the network
// through its DNS, makes the node's key and keeps the key's secret in a file
// only the owner can read.
//
// Usage: node tools/register_node.mjs \
//          --core-network development.blossm.network \
//          --node-network <the network's domain> \
//          --email <the owner's address> \
//          --out <absolute path of a file that is not there yet> \
//          --key-name <a label for the key>
//          [--scene <root>]   carry on with a node an earlier run registered
//          [--no-wait]        stop when the DNS record is not there yet
//
//        node tools/register_node.mjs \
//          --core-network development.blossm.network \
//          --node-network <the network's domain> \
//          --out <the file an earlier run wrote> \
//          --prove <the key's root>   only check that a kept key opens a connection
//
// It calls the deployed network, so only the owner runs it. What it prints:
// roots, the DNS record to publish, the path and how far it got. What it
// never prints, logs or puts in an error: the secret, the Basic value, a
// token, a cookie, the mailed code, the address or the idempotency value. A
// failed request is named by its status and its error's name alone.
//
// The mailed code is typed at a prompt that does not show it, and is never
// an argument.
//
// The key is made once and never asked for again: `key.create` makes a new
// key and secret on every call, and answers a secret only that once. The
// file is reserved, empty, before the key is asked for, so that a path that
// cannot be written is found while there is no secret yet. An answer that is
// lost leaves a key nobody holds the secret of, which opens nothing: the
// reservation is removed and the owner runs again for another key. From the
// first byte of a secret written, the file is kept whatever happens next.
//
// See docs/DEVELOPMENT_SETUP.md, "Registering another network's node".
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { actor, tokenClaims } from "./e2e/actor.mjs";

// The one network this tool may be pointed at. ponytail: one name, as the
// stress canary pins it; make it a list when there is a second environment.
export const CORE = "development.blossm.network";

const device = { type: "desktop", platform: "browser", agent: "blossm-register-node" };

// How many times a request that is safe to repeat is sent before giving up.
const TRIES = 3;

// What the tool stops with: a line for the owner, made only of text written
// here and values that are not secret.
export class Refusal extends Error {}
const refuse = (message, code = 1) => {
  throw Object.assign(new Refusal(message), { code });
};

const FLAGS = {
  "--core-network": 1,
  "--node-network": 1,
  "--email": 1,
  "--out": 1,
  "--key-name": 1,
  "--scene": 1,
  "--prove": 1,
  "--no-wait": 0,
};
const USAGE =
  "Usage: register-node --core-network <network> --node-network <domain> --email <address> --out <absolute path> --key-name <label> [--scene <root>] [--no-wait]\n" +
  "       register-node --core-network <network> --node-network <domain> --out <the kept file> --prove <the key's root>";

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const ROOT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The flags given. A flag that is not known, is given twice or has no value
// is refused, and so is a value that is not what its flag takes.
export const options = (argv) => {
  const given = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (!(name in FLAGS) || name in given) refuse(USAGE, 2);
    if (!FLAGS[name]) given[name] = true;
    else if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) refuse(USAGE, 2);
    else given[name] = argv[++i];
  }
  const proving = "--prove" in given;
  const needed = proving
    ? ["--core-network", "--node-network", "--out", "--prove"]
    : ["--core-network", "--node-network", "--email", "--out", "--key-name"];
  const allowed = proving ? needed : [...needed, "--scene", "--no-wait"];
  if (needed.some((name) => !(name in given)) || Object.keys(given).some((name) => !allowed.includes(name)))
    refuse(USAGE, 2);
  if (given["--core-network"] != CORE)
    refuse(`This tool registers nodes on ${CORE} only: --core-network has to be that.`, 2);
  const nodeNetwork = given["--node-network"];
  if (!DOMAIN.test(nodeNetwork) || nodeNetwork == CORE || nodeNetwork.endsWith(`.${CORE}`))
    refuse("--node-network has to be another network's domain, in lower case.", 2);
  for (const name of ["--scene", "--prove"])
    if (name in given && !ROOT.test(given[name])) refuse(`${name} takes a root, as an earlier run printed it.`, 2);
  if (!proving && !/^[^\s@]+@[^\s@]+$/.test(given["--email"]))
    refuse("--email takes an address.", 2);
  if (!proving && !given["--key-name"].trim()) refuse("--key-name takes a label.", 2);
  return {
    nodeNetwork,
    email: given["--email"],
    out: given["--out"],
    keyName: given["--key-name"],
    scene: given["--scene"],
    prove: given["--prove"],
    wait: !given["--no-wait"],
  };
};

// Where the secret may be kept: an absolute path, in a directory that is
// there and is in no repository, so that the secret cannot be committed.
// With `kept` the file has to be there, a plain file; without, nothing may
// be there, a link that leads nowhere included. Answers the path with its
// directory's links followed.
export const place = (out, { kept = false } = {}) => {
  if (!path.isAbsolute(out)) refuse("--out has to be an absolute path.", 2);
  let dir;
  try {
    dir = fs.realpathSync(path.dirname(out));
  } catch {
    refuse("--out is in a directory that is not there.", 2);
  }
  if (!fs.statSync(dir).isDirectory()) refuse("--out is in something that is not a directory.", 2);
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git")))
      refuse("--out is inside a repository. Keep the secret somewhere that is never committed.", 2);
    if (at == path.dirname(at)) break;
  }
  const file = path.join(dir, path.basename(out));
  const found = fs.lstatSync(file, { throwIfNoEntry: false });
  if (kept && !found?.isFile()) refuse("--out is not a file an earlier run kept.", 2);
  if (!kept && found)
    refuse(
      found.isSymbolicLink()
        ? "--out is a link. Name a file that is not there yet."
        : "--out is already there. Name a file that is not there yet: nothing is written over.",
      2
    );
  return file;
};

// Makes the file, empty, for the owner alone. Fails when anything is there,
// and never follows a link. The mode is set again on the open file, so that
// no umask leaves it wider or narrower.
const reserve = (file) => {
  const { O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW } = fs.constants;
  const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  fs.fchmodSync(fd, 0o600);
  return fd;
};

// What is said of a request that did not go as asked: its status and the
// name of its error, and nothing else of its answer.
const said = ({ status, body } = {}) =>
  `status ${status}${typeof body?.code == "string" && /^[A-Za-z]+$/.test(body.code) ? ` ${body.code}` : ""}`;

// The network's gateways as one caller, with the cookies held in memory
// only. A redirect is refused: nothing this tool sends is sent on to
// somewhere else. A request that gets no answer is `{ unanswered }` with
// the error's name, never its message.
const caller = ({ fetchFn, timeout }) => {
  const person = actor("owner", {
    network: CORE,
    timeout,
    fetchFn: (url, init) => fetchFn(url, { ...init, redirect: "error" }),
  });
  const safely = (fn) => (...args) =>
    fn(...args).catch((error) => ({
      unanswered: typeof error?.name == "string" && /^[A-Za-z]+$/.test(error.name) ? error.name : "Error",
    }));
  return { context: person.context, command: safely(person.command) };
};
const outcome = (reply) => (reply.unanswered ? `no answer (${reply.unanswered})` : said(reply));

// Checks that the kept secret opens a connection for the key: a 200 with a
// token for the node's network. The token is looked at and dropped.
const prove = async ({ person, root, secret, nodeNetwork }) => {
  const reply = await person.command("connection.system", "open", {}, { auth: { basic: `${root}:${secret}` } });
  if (reply.unanswered || reply.status != 200) return outcome(reply);
  const token = reply.body?.token?.value;
  if (typeof token != "string" || !token) return "status 200 with no token";
  let network;
  try {
    network = tokenClaims(token).context.network;
  } catch {
    return "status 200 with a token that cannot be read";
  }
  if (network != nodeNetwork) return "status 200 with a token for another network";
};

// `ask(question)` answers what the owner typed, unseen. `pause(question)`
// returns once the owner has pressed Enter. Both are the terminal's in a
// real run. Returns the exit code: 0 done, 1 failed, 2 refused before
// anything was sent, 3 waiting for the DNS record.
export const work = async ({ argv, fetchFn = fetch, ask, pause, print, timeout = 90000, sleep = (ms) => new Promise((go) => setTimeout(go, ms)) }) => {
  const { nodeNetwork, email, out, keyName, scene, prove: proving, wait } = options(argv);
  const file = place(out, { kept: Boolean(proving) });
  const person = caller({ fetchFn, timeout });

  if (proving) {
    const failed = await prove({ person, root: proving, secret: fs.readFileSync(file, "utf8"), nodeNetwork });
    if (failed) refuse(`The key ${proving} did not open a connection: ${failed}. The file is kept: ${file}`);
    print(`The key ${proving} opens a connection for ${nodeNetwork}. Its secret is in ${file}`);
    return 0;
  }

  // A request that changes nothing when it is sent twice, sent until it is
  // answered with something other than a server's failure.
  const repeated = async (send) => {
    for (let tries = 1; ; tries++) {
      const reply = await send();
      if (!(reply.unanswered || reply.status >= 500) || tries == TRIES) return reply;
      await sleep(1000 * tries);
    }
  };
  const expect = (what, reply, ...statuses) => {
    if (reply.unanswered || !statuses.includes(reply.status)) refuse(`${what} failed: ${outcome(reply)}.`);
    return reply.body;
  };

  // Sign in. Nothing here is repeated: each start is a new session.
  expect("Starting a session", await person.command("session.core", "start", { device }), 202);
  expect("Mailing a code", await person.command("session.core", "save", { email }), 202);
  const code = (await ask("The code mailed to that address (it is not shown as you type):")).trim();
  if (!code) refuse("No code was typed. Nothing was registered.");
  expect("Signing in with the code", await person.command("challenge.core", "answer", { code }), 202);
  print("Signed in.");

  // The node: a new one, or the one an earlier run registered, found by its
  // scene. A node is known by its session and the idempotency value, so the
  // value is kept for every try of this run and is of no use to a later one.
  let sceneRoot = scene;
  if (!sceneRoot) {
    const idempotency = randomUUID();
    const { receipt } = expect(
      "Registering the node",
      await repeated(() => person.command("node.system", "register", { network: nodeNetwork }, { idempotency })),
      202
    );
    if (!ROOT.test(receipt?.node?.root ?? "") || !ROOT.test(receipt?.scene?.root ?? ""))
      refuse("Registering the node failed: status 202 with no node and scene.");
    sceneRoot = receipt.scene.root;
    print(`Registered the node ${receipt.node.root} for ${nodeNetwork}, in the scene ${sceneRoot}.`);
  }
  const resume = `To carry on with this node, run again with: --scene ${sceneRoot}`;
  print(resume);

  // Into the node's scene, which a sign-in starts outside of.
  if (person.context()?.scene?.root != sceneRoot)
    expect(
      "Entering the node's scene",
      await repeated(() => person.command("session.core", "change-scene", { scene: sceneRoot })),
      200,
      202
    );
  const node = person.context()?.node?.root;
  if (person.context()?.scene?.root != sceneRoot || !ROOT.test(node ?? ""))
    refuse("That scene is not a node's, or the session did not enter it.");

  // The proof: the network's DNS names the node. The record is public by
  // its nature, and is printed for the owner to publish.
  for (let registering = 0; ; ) {
    const reply = await repeated(() => person.command("node.system", "verify"));
    if ([200, 202, 204].includes(reply.status)) break;
    if (reply.status == 409 && reply.body?.info?.reason == "registering" && ++registering < 10) {
      await sleep(2000);
      continue;
    }
    const { record, type, value } = (reply.status == 400 && reply.body?.info) || {};
    if (!record) refuse(`Verifying the node failed: ${outcome(reply)}. ${resume}`);
    // The node is of the network it was registered for, not the one named now.
    if (record != `_blossm.${nodeNetwork}` || type != "TXT" || value != `blossm-node=${node}`)
      refuse(`That node was not registered for ${nodeNetwork}. Nothing was made.`);
    print(`Publish this DNS record, then let it be checked again:\n  ${record}  TXT  "${value}"`);
    if (!wait) {
      print(resume);
      return 3;
    }
    await pause("Press Enter once the record is published, or Ctrl-C to stop and carry on later:");
  }
  print(`The node ${node} is verified.`);

  // The key, asked for once. The file is reserved first.
  let fd;
  try {
    fd = reserve(file);
  } catch {
    refuse(`The file could not be made: ${file}. No key was made. ${resume}`);
  }
  const unreserve = () => {
    fs.closeSync(fd);
    fs.unlinkSync(file);
  };
  const reply = await person.command("key.system", "create", { name: keyName, roles: ["NodeNetwork"] });
  const { root, secret } = (!reply.unanswered && reply.status == 202 && reply.body) || {};
  if (!ROOT.test(root ?? "") || typeof secret != "string" || !secret) {
    unreserve();
    refuse(
      `Making the key failed: ${reply.status == 202 ? "status 202 with no root and secret" : outcome(reply)}. ` +
        `It was not asked for again. If a key was made, nobody holds its secret and it opens nothing. ${resume}`
    );
  }
  // From here the file holds a secret, or part of one, and is kept.
  try {
    fs.writeSync(fd, secret);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
  } catch {
    refuse(`The secret of the key ${root} could not be written whole. What was written is kept: ${file}. Revoke that key and run again. ${resume}`);
  }
  print(`Made the key ${root}. Its secret is in ${file}`);

  const failed = await prove({ person, root, secret, nodeNetwork });
  if (failed)
    refuse(
      `The key ${root} did not open a connection: ${failed}. The file is kept: ${file}\n` +
        `Check it again with: --core-network ${CORE} --node-network ${nodeNetwork} --out ${file} --prove ${root}`
    );
  print(`The key ${root} opens a connection for ${nodeNetwork}. Done.`);
  return 0;
};

// One line typed at the terminal. With `shown` false nothing typed is
// written back.
const typed = (question, { shown }) =>
  new Promise((answer, fail) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return fail(new Refusal("This needs a terminal: the code is typed, never passed."));
    stdout.write(`${question} `);
    let line = "";
    const done = (fn, value) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", take);
      stdout.write("\n");
      fn(value);
    };
    const take = (data) => {
      for (const char of data.toString("utf8")) {
        if (char == "\u0003") return done(fail, new Refusal("Stopped."));
        if (char == "\r" || char == "\n") return done(answer, line);
        if (char == "\u007f" || char == "\b") line = line.slice(0, -1);
        else if (char >= " ") {
          line += char;
          if (shown) stdout.write(char);
        }
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", take);
  });

if (process.argv[1] == fileURLToPath(import.meta.url))
  work({
    argv: process.argv.slice(2),
    ask: (question) => typed(question, { shown: false }),
    pause: (question) => typed(question, { shown: false }),
    print: (line) => console.log(line),
  }).then(
    (code) => (process.exitCode = code),
    (error) => {
      // Only what was written here is printed: never an error from elsewhere.
      console.error(error instanceof Refusal ? error.message : "The node could not be registered");
      process.exitCode = error instanceof Refusal ? error.code ?? 1 : 1;
    }
  );
