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

import { parse } from "yaml";
import { actor, tokenClaims } from "./e2e/actor.mjs";
import { errorName } from "./e2e/shown.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
export const CORE = "development.blossm.network";

const configuredCoreNetwork = (env = "development") => {
  const configFile = path.join(REPO, "config.yaml");
  if (!fs.existsSync(configFile)) return env === "development" ? CORE : undefined;
  const app = parse(fs.readFileSync(configFile, "utf8")) || {};
  const prefix = app.environmentPrefixes?.[env];
  if (prefix === undefined || !app.network) return undefined;
  return `${prefix}${app.network}`;
};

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
  "-e": 1,
  "--env": 1,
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
  "Usage: register-node [-e <env>] --core-network <network> --node-network <domain> --email <address> --out <absolute path> --key-name <label> [--scene <root>] [--no-wait]\n" +
  "       register-node [-e <env>] --core-network <network> --node-network <domain> --out <the kept file> --prove <the key's root>";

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
  const env = given["-e"] ?? given["--env"] ?? "development";
  if ("-e" in given && "--env" in given) refuse(USAGE, 2);
  const envFlags = ["-e", "--env"];
  const needed = proving
    ? ["--core-network", "--node-network", "--out", "--prove"]
    : ["--core-network", "--node-network", "--email", "--out", "--key-name"];
  const allowed = proving
    ? [...needed, ...envFlags]
    : [...needed, ...envFlags, "--scene", "--no-wait"];
  if (needed.some((name) => !(name in given)) || Object.keys(given).some((name) => !allowed.includes(name)))
    refuse(USAGE, 2);
  const coreNetwork = configuredCoreNetwork(env);
  if (!coreNetwork)
    refuse(`No core network is configured in config.yaml for environment "${env}".`, 2);
  if (given["--core-network"] != coreNetwork)
    refuse(`This tool registers nodes on ${coreNetwork} only: --core-network has to be that.`, 2);
  const nodeNetwork = given["--node-network"];
  if (!DOMAIN.test(nodeNetwork) || nodeNetwork == coreNetwork || nodeNetwork.endsWith(`.${coreNetwork}`))
    refuse("--node-network has to be another network's domain, in lower case.", 2);
  for (const name of ["--scene", "--prove"])
    if (name in given && !ROOT.test(given[name])) refuse(`${name} takes a root, as an earlier run printed it.`, 2);
  if (!proving && !/^[^\s@]+@[^\s@]+$/.test(given["--email"]))
    refuse("--email takes an address.", 2);
  if (!proving && !given["--key-name"].trim()) refuse("--key-name takes a label.", 2);
  return {
    env,
    coreNetwork,
    nodeNetwork,
    email: given["--email"],
    out: given["--out"],
    keyName: given["--key-name"],
    scene: given["--scene"],
    prove: given["--prove"],
    wait: !given["--no-wait"],
  };
};

// Whether two readings are of the same file or directory.
const same = (a, b) => a.dev === b.dev && a.ino === b.ino;

// Why a directory may not hold the secret, or nothing. It has to be the
// owner's own, with nobody else able to write to it, so that nobody else
// can put something in the file's place: owned by the user who runs the
// tool and not writable by its group or by others. And it has to be in no
// repository, so that the secret cannot be committed. `dir` is a path with
// its links followed, and `held` what is known of the directory there.
const unfit = (dir, held) => {
  if (!held.isDirectory()) return "--out is in something that is not a directory.";
  if (held.uid !== process.getuid() || held.mode & 0o022)
    return "--out is in a directory that is not yours alone: it has to be owned by you and writable by nobody else.";
  for (let at = dir; ; at = path.dirname(at)) {
    if (fs.existsSync(path.join(at, ".git")))
      return "--out is inside a repository. Keep the secret somewhere that is never committed.";
    if (at == path.dirname(at)) return;
  }
};

// Where the secret is to be kept: an absolute path, in a directory that is
// fit for it, with nothing there yet, a link that leads nowhere included.
// Answers the path with its directory's links followed. This is a first
// look, so that a path that will not do is refused before anything is
// sent: `reserve` looks again when the file is made.
export const place = (out) => {
  if (!path.isAbsolute(out)) refuse("--out has to be an absolute path.", 2);
  let dir;
  try {
    dir = fs.realpathSync(path.dirname(out));
  } catch {
    refuse("--out is in a directory that is not there.", 2);
  }
  const problem = unfit(dir, fs.statSync(dir));
  if (problem) refuse(problem, 2);
  const file = path.join(dir, path.basename(out));
  const found = fs.lstatSync(file, { throwIfNoEntry: false });
  if (found)
    refuse(
      found.isSymbolicLink()
        ? "--out is a link. Name a file that is not there yet."
        : "--out is already there. Name a file that is not there yet: nothing is written over.",
      2
    );
  return file;
};

// Makes the file, empty, for the owner alone, and holds on to it and to its
// directory. Time has passed since `place` looked, a sign-in and perhaps a
// long wait for DNS, so the directory is opened and looked at again here:
// still where its path leads, still fit. The file is made only if nothing
// is there, never through a link, and its mode is set on the open file, so
// that no umask leaves it wider or narrower.
//
// Node opens a file by its path alone, so what is held is checked against
// the path afterwards, and again before every use: `bound` says whether the
// path still leads, through the same directory, to the very file that was
// made, with no other name. What the tool writes goes to the open file.
// What it removes it removes by path, and only while `bound` and empty.
// Throws a Refusal when the directory will not do, and anything else when
// the file cannot be made.
const reserve = (file) => {
  const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_DIRECTORY } = fs.constants;
  const dir = path.dirname(file);
  const dirFd = fs.openSync(dir, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  const held = fs.fstatSync(dirFd);
  let fd;
  const close = () => {
    for (const open of [fd, dirFd]) if (open !== undefined) fs.closeSync(open);
  };
  const there = () => {
    try {
      return fs.realpathSync(dir) == dir && same(fs.statSync(dir), held);
    } catch {
      return false;
    }
  };
  const bound = () => {
    try {
      const made = fs.fstatSync(fd);
      return there() && made.isFile() && made.nlink === 1 && same(fs.lstatSync(file), made);
    } catch {
      return false;
    }
  };
  try {
    if (!there()) refuse("--out is in a directory that was replaced while this ran.");
    const problem = unfit(dir, held);
    if (problem) refuse(problem);
    fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    fs.fchmodSync(fd, 0o600);
    if (!bound()) refuse("--out is in a directory that was replaced while this ran.");
  } catch (error) {
    // A file made a moment ago in a place that then moved is left alone.
    close();
    throw error;
  }
  return {
    bound,
    size: () => fs.fstatSync(fd).size,
    // Takes the reservation away again: only the very file that was made,
    // and only while it is empty. Says whether it did.
    remove: () => {
      const removing = bound() && fs.fstatSync(fd).size === 0;
      if (removing) fs.unlinkSync(file);
      close();
      return removing;
    },
    // Writes every byte, however few the system takes at a time, and has
    // the disk take the file and then the directory's entry for it.
    keep: (bytes, write) => {
      for (let at = 0; at < bytes.length; ) {
        const wrote = write(fd, bytes, at, bytes.length - at);
        if (!Number.isInteger(wrote) || wrote <= 0) throw new Error("nothing was written");
        at += wrote;
      }
      fs.fsyncSync(fd);
      fs.fsyncSync(dirFd);
      close();
    },
  };
};

// The secret an earlier run kept, read for the proof. The file is opened
// once, never through a link, and what was opened is what is looked at and
// read: a plain file of the owner's, for the owner alone, with one name.
// It is never opened again by its path.
const kept = (out) => {
  if (!path.isAbsolute(out)) refuse("--out has to be an absolute path.", 2);
  const no = () => refuse("--out is not a file this tool kept: a plain file of yours, for you alone.", 2);
  let fd;
  try {
    fd = fs.openSync(out, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    no();
  }
  try {
    const held = fs.fstatSync(fd);
    if (
      !held.isFile() ||
      held.uid !== process.getuid() ||
      (held.mode & 0o777) !== 0o600 ||
      held.nlink !== 1 ||
      held.size < 1 ||
      held.size > 4096
    )
      no();
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
};

// What is said of a request that did not go as asked: its status, a number,
// and its error's name when that is one of the names this network's errors
// have. Nothing else of an answer is ever copied into what is printed: a
// value from outside may be a secret, whatever it is called.
const said = ({ status, body } = {}) =>
  `status ${Number(status)}${errorName(body?.code) ? ` ${errorName(body.code)}` : ""}`;

// The errors a request that got no answer is known to end with.
const UNANSWERED = ["TimeoutError", "AbortError", "TypeError"];

// The network's gateways as one caller, with the cookies held in memory
// only. A redirect is refused: nothing this tool sends is sent on to
// somewhere else. A request that gets no answer is `{ unanswered }` with
// the error's name when it is a known one, and never its message.
const caller = ({ network, fetchFn, timeout }) => {
  const person = actor("owner", {
    network,
    timeout,
    fetchFn: (url, init) => fetchFn(url, { ...init, redirect: "error" }),
  });
  const safely = (fn) => (...args) =>
    fn(...args).catch((error) => ({
      unanswered: UNANSWERED.includes(error?.name) ? ` (${error.name})` : "",
    }));
  return { context: person.context, command: safely(person.command) };
};
const outcome = (reply) => (reply.unanswered !== undefined ? `no answer${reply.unanswered}` : said(reply));

// Checks that the kept secret opens a connection for the key: a 200 with a
// token for the node's network. The token is looked at and dropped.
const prove = async ({ person, root, secret, nodeNetwork }) => {
  const reply = await person.command("connection.system", "open", {}, { auth: { basic: `${root}:${secret}` } });
  if (reply.unanswered !== undefined || reply.status != 200) return outcome(reply);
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
export const work = async ({
  argv,
  fetchFn = fetch,
  ask,
  pause,
  print,
  timeout = 90000,
  sleep = (ms) => new Promise((go) => setTimeout(go, ms)),
  write = fs.writeSync,
}) => {
  const { coreNetwork, nodeNetwork, email, out, keyName, scene, prove: proving, wait } = options(argv);
  const person = caller({ network: coreNetwork, fetchFn, timeout });

  if (proving) {
    const failed = await prove({ person, root: proving, secret: kept(out), nodeNetwork });
    if (failed) refuse(`The key ${proving} did not open a connection: ${failed}. The file is kept: ${out}`);
    print(`The key ${proving} opens a connection for ${nodeNetwork}. Its secret is in ${out}`);
    return 0;
  }
  const file = place(out);

  // A request that changes nothing when it is sent twice, sent until it is
  // answered with something other than a server's failure.
  const repeated = async (send) => {
    for (let tries = 1; ; tries++) {
      const reply = await send();
      if (!(reply.unanswered !== undefined || reply.status >= 500) || tries == TRIES) return reply;
      await sleep(1000 * tries);
    }
  };
  const expect = (what, reply, ...statuses) => {
    if (reply.unanswered !== undefined || !statuses.includes(reply.status)) refuse(`${what} failed: ${outcome(reply)}.`);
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
    if (reply.unanswered === undefined && [200, 202].includes(reply.status)) {
      // Verified now or before, the node is of the network its answer
      // names. With `--scene` this is where a scene of another network's
      // node is found out, before there is a key.
      if (reply.body?.network !== nodeNetwork)
        refuse(`That node was not registered for ${nodeNetwork}. Nothing was made.`);
      break;
    }
    if (reply.status == 409 && reply.body?.info?.reason == "registering" && ++registering < 10) {
      await sleep(2000);
      continue;
    }
    const { record, type, value } = (reply.unanswered === undefined && reply.status == 400 && reply.body?.info) || {};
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
  let reserved;
  try {
    reserved = reserve(file);
  } catch (error) {
    refuse(`${error instanceof Refusal ? error.message : `The file could not be made: ${file}.`} No key was made. ${resume}`);
  }
  const reply = await person.command("key.system", "create", { name: keyName, roles: ["NodeNetwork"] });
  const { root, secret } = (reply.unanswered === undefined && reply.status == 202 && reply.body) || {};
  if (!ROOT.test(root ?? "") || typeof secret != "string" || !secret) {
    const removed = reserved.remove();
    refuse(
      `Making the key failed: ${reply.status == 202 ? "status 202 with no root and secret" : outcome(reply)}. ` +
        `It was not asked for again. If a key was made, nobody holds its secret and it opens nothing. ` +
        `${removed ? "" : `The file was not removed: it is no longer the empty file this run made. `}${resume}`
    );
  }
  // The secret goes only into the file this run made, where it made it.
  if (!reserved.bound()) {
    reserved.remove();
    refuse(
      `The file was moved or replaced while the key ${root} was made, so its secret was not written anywhere. ` +
        `Revoke that key and run again. ${resume}`
    );
  }
  // From the first byte written the file is kept, whatever happens next.
  try {
    reserved.keep(Buffer.from(secret, "utf8"), write);
  } catch {
    const partly = reserved.size() > 0;
    if (!partly) reserved.remove();
    refuse(
      `The secret of the key ${root} could not be written whole. ` +
        `${partly ? `What was written is kept and is not the whole secret: ${file}.` : "Nothing of it was written."} ` +
        `Revoke that key and run again. ${resume}`
    );
  }
  print(`Made the key ${root}. Its secret is in ${file}`);

  const failed = await prove({ person, root, secret, nodeNetwork });
  if (failed)
    refuse(
      `The key ${root} did not open a connection: ${failed}. The file is kept: ${file}\n` +
        `Check it again with: --core-network ${coreNetwork} --node-network ${nodeNetwork} --out ${file} --prove ${root}`
    );
  print(`The key ${root} opens a connection for ${nodeNetwork}. Done.`);
  return 0;
};

// One line typed at a terminal, which nothing typed is written back to:
// the terminal is put in raw mode, where it shows nothing by itself, and
// only the question and a newline are written. Raw mode is ended however
// this ends: Enter, Ctrl-C, the input closing or failing.
export const typed = (question, { input = process.stdin, output = process.stdout } = {}) =>
  new Promise((answer, fail) => {
    if (!input.isTTY) return fail(new Refusal("This needs a terminal: the code is typed, never passed."));
    let line = "";
    const done = (fn, value) => {
      input.removeListener("data", take);
      input.removeListener("end", closed);
      input.removeListener("error", closed);
      try {
        input.setRawMode(false);
        input.pause();
        output.write("\n");
      } finally {
        fn(value);
      }
    };
    const closed = () => done(fail, new Refusal("The terminal closed before anything was typed."));
    const take = (data) => {
      for (const char of data.toString("utf8")) {
        if (char == "\u0003" || char == "\u0004") return done(fail, new Refusal("Stopped."));
        if (char == "\r" || char == "\n") return done(answer, line);
        if (char == "\u007f" || char == "\b") line = line.slice(0, -1);
        else if (char >= " ") line += char;
      }
    };
    try {
      input.setRawMode(true);
      input.on("data", take);
      input.once("end", closed);
      input.once("error", closed);
      input.resume();
      output.write(`${question} `);
    } catch {
      done(fail, new Refusal("The terminal could not be read."));
    }
  });

// A run from the command line. Only what was written here reaches the
// streams: a Refusal's own line, or one fixed line for anything else, and
// never an error from elsewhere or where it was thrown from.
export const main = async ({ argv, input = process.stdin, output = process.stdout, errors = process.stderr, ...given }) => {
  try {
    return await work({
      ...given,
      argv,
      ask: (question) => typed(question, { input, output }),
      pause: (question) => typed(question, { input, output }),
      print: (line) => output.write(`${line}\n`),
    });
  } catch (error) {
    const refusal = error instanceof Refusal;
    errors.write(`${refusal ? error.message : "The node could not be registered."}\n`);
    return refusal ? error.code ?? 1 : 1;
  }
};

if (process.argv[1] == fileURLToPath(import.meta.url))
  main({ argv: process.argv.slice(2) }).then((code) => (process.exitCode = code));
