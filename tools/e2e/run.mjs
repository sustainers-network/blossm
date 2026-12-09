// Plays a deployed network as several people would, through its gateways.
// Usage: node tools/e2e/run.mjs [scenario ...] [--network <domain>]
//          [--email <address>] [--node-network <domain>] [--resume]
//
// A run makes its own people: none is known to the network from a run
// before. --resume goes on with the last run's instead.
//
// Every step makes real requests and is marked passed or failed. A step that
// cannot run yet (no emailed code given, a DNS record not published) says
// what it needs. Exits 1 if any step failed.
import readline from "node:readline/promises";
import fs from "node:fs";

import { actor, address, begin, needs, stateDir } from "./actor.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const network = flag("network", "development.blossm.network");
const email = flag("email", process.env.E2E_EMAIL);
const nodeNetwork = flag("node-network", process.env.E2E_NODE_NETWORK);
const resume =
  args.includes("--resume") && args.splice(args.indexOf("--resume"), 1);

const dir = stateDir(network, email);
const tag = begin(dir, { resume });

// What a failed step prints of an answer. An answer may carry a secret or a
// token that is given once: it is never printed.
export const shown = (body) =>
  JSON.stringify(body, (key, value) =>
    /secret|token/i.test(key) ? "(not shown)" : value,
  ).slice(0, 300);

export class Waiting extends Error {
  constructor(what, options) {
    super(what);
    this.options = options;
  }
}

// Colour and the in-place progress line only when a person is watching.
const tty = process.stdout.isTTY;
const paint = (code, text) => (tty ? `\x1b[${code}m${text}\x1b[0m` : text);
const marks = {
  ok: paint(32, "✓"),
  FAIL: paint(31, "✗"),
  wait: paint(33, "…"),
};

// Which directory an address's actors are in can't be read from its name.
console.log(paint(2, `Run ${tag}. Actors kept in ${dir}`));

const results = [];
const world = {
  network,
  nodeNetwork,
  actor: (name) => actor(name, { network, dir }),
  emailFor: (name) => {
    if (!email)
      throw new Waiting("an address to sign in with: pass --email <address>", {
        resume: false,
      });
    return address(email, tag, name);
  },
  ask: async (question) => {
    if (!process.stdin.isTTY)
      throw new Waiting(`an answer at a terminal: ${question}`);
    const prompt = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await prompt.question(`\n    ${paint(1, question)} `);
    prompt.close();
    return answer.trim();
  },
  wait: (what) => {
    throw new Waiting(what);
  },
  // Fails the step unless the response has one of the statuses.
  expect: ({ status, body }, ...statuses) => {
    if (!statuses.includes(status))
      throw new Error(
        `expected ${statuses.join(" or ")}, got ${status}: ${shown(body)}`,
      );
    return body;
  },
  // Events are written through queues, so what a command changed shows a
  // moment later. Retries the check until it holds, for up to 20 seconds.
  eventually: async (fn) => {
    for (let tries = 0; ; tries++) {
      try {
        return await fn();
      } catch (error) {
        if (tries >= 9) throw error;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
  },
  check: (condition, message) => {
    if (!condition) throw new Error(message);
  },
};

const scenarios = fs
  .readdirSync(new URL("./scenarios", import.meta.url))
  .filter((file) => file.endsWith(".mjs"))
  .sort()
  .map((file) => file.slice(0, -4));
const chosen = args.length ? args : scenarios;

for (const name of chosen) {
  if (!scenarios.includes(name)) {
    console.error(`No scenario ${name}. There are: ${scenarios.join(", ")}`);
    process.exit(2);
  }
  console.log(`\n${paint(1, name.replace(/^\d+_/, ""))}`);
  const { default: scenario } = await import(`./scenarios/${name}.mjs`);
  let blocked;
  const step = async (label, fn) => {
    if (blocked) return results.push(["skip", name, label, blocked]);
    // Shows the step while it runs: some take half a minute.
    if (tty) process.stdout.write(paint(2, `  -  ${label}`));
    const done = (line) => console.log(`${tty ? "\r\x1b[2K" : ""}${line}`);
    try {
      await fn();
      results.push(["ok", name, label]);
      done(`  ${marks.ok}  ${label}`);
    } catch (error) {
      const waiting = error instanceof Waiting;
      const kind = waiting ? "wait" : "FAIL";
      results.push([kind, name, label, error.message]);
      done(`  ${marks[kind]}  ${label}`);
      console.log(
        paint(
          waiting ? 33 : 31,
          `       ${waiting ? needs(error.message, error.options) : error.message}`,
        ),
      );
      // What follows in a scenario builds on this step.
      if (waiting) blocked = error.message;
    }
  };
  await scenario({ ...world, step });
}

const count = (kind) => results.filter(([k]) => k == kind).length;
console.log(
  `\n${[
    `${count("ok")} passed`,
    count("FAIL") && paint(31, `${count("FAIL")} failed`),
    count("wait") && paint(33, `${count("wait")} waiting`),
    count("skip") && `${count("skip")} not run yet`,
  ]
    .filter(Boolean)
    .join(", ")}`,
);
process.exit(count("FAIL") ? 1 : 0);
