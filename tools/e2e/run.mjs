// Plays a deployed network as several people would, through its gateways.
// Usage: node tools/e2e/run.mjs [scenario ...] [--network <domain>]
//          [--email <address>] [--node-network <domain>] [--fresh]
//
// Every step makes real requests and prints `ok` or `FAIL`. A step that
// cannot run yet (no emailed code given, a DNS record not published) prints
// `wait` with what it needs. Exits 1 if any step failed.
import readline from "node:readline/promises";
import fs from "node:fs";

import { actor, stateDir } from "./actor.mjs";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const network = flag("network", "development.blossm.network");
const email = flag("email", process.env.E2E_EMAIL);
const nodeNetwork = flag("node-network", process.env.E2E_NODE_NETWORK);
const fresh = args.includes("--fresh") && args.splice(args.indexOf("--fresh"), 1);

const dir = stateDir(network);
if (fresh) fs.rmSync(dir, { recursive: true, force: true });

export class Waiting extends Error {}

const results = [];
const world = {
  network,
  nodeNetwork,
  actor: (name) => actor(name, { network, dir }),
  // The address an actor signs in with: the given one, plus-addressed, so
  // every actor's code arrives in the one inbox.
  emailFor: (name) => {
    if (!email)
      throw new Waiting("an address to sign in with: pass --email <address>");
    const [local, domain] = email.split("@");
    return `${local}+e2e-${name}@${domain}`;
  },
  ask: async (question) => {
    if (!process.stdin.isTTY)
      throw new Waiting(`an answer at a terminal: ${question}`);
    const prompt = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await prompt.question(`      ${question} `);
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
        `expected ${statuses.join(" or ")}, got ${status}: ${JSON.stringify(
          body
        ).slice(0, 300)}`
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
  console.log(`\n${name}`);
  const { default: scenario } = await import(`./scenarios/${name}.mjs`);
  let blocked;
  const step = async (label, fn) => {
    if (blocked) return results.push(["skip", name, label, blocked]);
    try {
      await fn();
      results.push(["ok", name, label]);
      console.log(`  ok    ${label}`);
    } catch (error) {
      const waiting = error instanceof Waiting;
      results.push([waiting ? "wait" : "FAIL", name, label, error.message]);
      console.log(`  ${waiting ? "wait " : "FAIL "} ${label}: ${error.message}`);
      // What follows in a scenario builds on this step.
      if (waiting) blocked = error.message;
    }
  };
  await scenario({ ...world, step });
}

const count = (kind) => results.filter(([k]) => k == kind).length;
console.log(
  `\n${count("ok")} ok, ${count("FAIL")} failed, ${count("wait")} waiting, ${count(
    "skip"
  )} not run behind a wait`
);
process.exit(count("FAIL") ? 1 : 0);
