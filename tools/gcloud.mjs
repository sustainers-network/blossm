// What the owner-run tools that call gcloud share: the one project they may
// touch, the command runner, and how a failure is told without repeating
// what gcloud printed. Nothing here runs when the module is loaded.
import { execFile } from "node:child_process";

import { DEVELOPMENT } from "./stress/canary.mjs";

// What the configuration has to say. These tools are of this project and
// this location, as a stress run is of the development network.
export const PROJECT = "blossm-network-development";
export const LOCATION = "us-east1";

// A refusal: nothing is written or changed. One that says `again` is of a
// reading that may only not be there yet.
export class Refusal extends Error {
  constructor(message, again = false) {
    super(message);
    this.again = again;
  }
}
export const refuse = (message) => {
  throw new Refusal(message);
};

// The project and location a tool works in, or a refusal for a
// configuration that names others.
export const placeOf = (config) => {
  const gcp = config?.vendors?.cloud?.gcp;
  const target = `${config?.environmentPrefixes?.development}${config?.network}`;
  const [project, location] = [gcp?.projects?.development, gcp?.defaults?.region];
  if (target !== DEVELOPMENT) refuse(`config.yaml's development network is not ${DEVELOPMENT}`);
  if (project !== PROJECT) refuse(`config.yaml's development project is not ${PROJECT}`);
  if (location !== LOCATION) refuse(`config.yaml's region is not ${LOCATION}`);
  return { project, location };
};

// Multi-environment resolver for operator scripts supporting `-e <env>`.
export const placeFor = (config, env = "development") => {
  const gcp = config?.vendors?.cloud?.gcp;
  const prefix = config?.environmentPrefixes?.[env];
  const project = gcp?.projects?.[env];
  const location = gcp?.defaults?.region;
  if (prefix === undefined || !config?.network)
    refuse(`config.yaml has no network configured for environment "${env}"`);
  if (!project)
    refuse(`config.yaml has no GCP project configured for environment "${env}"`);
  if (!location)
    refuse("config.yaml has no default GCP region configured");
  return {
    env,
    network: `${prefix}${config.network}`,
    project,
    location,
  };
};

// Why a command or a request failed, as one of four kinds. What gcloud
// printed and what a service answered are looked at for the kind and never
// repeated: either can hold the address of the account signed in.
// `roles` names the roles the tool's work takes.
export const denied = (roles) =>
  `permission denied: the account signed in needs ${roles} on ${PROJECT}`;
export const LOGIN = "the login has expired or is missing: run `gcloud auth login`";
// `shown` is the command for the owner to run by hand. It holds no token.
export const whyFailed = (error, shown, roles) => {
  const stderr = typeof error?.stderr == "string" ? error.stderr : "";
  if (error?.code === "ENOENT") return "gcloud is not installed, or is not on the PATH";
  if (/PERMISSION_DENIED/.test(stderr)) return denied(roles);
  if (/reauthenticat|gcloud auth login|credentialed accounts|active account/i.test(stderr))
    return LOGIN;
  return `it failed for another reason: run \`${shown}\` to see why`;
};

// Runs a command and answers what it printed, or throws with the `code` it
// failed by and the `stderr` it printed: that goes with the failure to be
// told apart by, and is never printed.
export const run = (command, args) =>
  new Promise((resolve, reject) =>
    execFile(command, args, { maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      error ? reject(Object.assign(error, { stderr })) : resolve(stdout)
    )
  );
