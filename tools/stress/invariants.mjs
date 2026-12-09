// What must hold of the events a store keeps, whatever order overlapping
// requests ran in, and the pieces a race is built from: a seeded source of
// order, and pauses at a store's reads and writes drawn from it.
//
// The races that use these run on tools/runtime.mjs, which models the
// database: one list of events per store and one transaction at a time. They
// show what the commands and the stores' own rules do with overlapping
// work. They show nothing of PostgreSQL's locks, isolation, pool or speed:
// that is Toolbox's PostgreSQL suites' to show.

// The seeds every race runs under. A failure names its seed, and the same
// seed gives the same pauses again.
// STRESS_SEEDS=500 runs seeds 1 to 500, to look further than the gate does,
// and STRESS_SEED=160 runs that one seed again.
export const SEEDS = process.env.STRESS_SEED
  ? [Number(process.env.STRESS_SEED)]
  : Array.from(
      { length: Number(process.env.STRESS_SEEDS) || 10 },
      (_, index) => index + 1
    );

// mulberry32: a small generator, the same numbers for the same seed.
export const prng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const shuffled = (random) => (list) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};

// Makes every read and write of these stores wait a drawn number of turns,
// so that overlapping runs take their steps in an order the seed decides.
// `also` runs last at a point, for a race that holds runs there as well:
// a run let go from it reads or writes at once.
export const jitter = (stores, random, { most = 4, also = {} } = {}) => {
  const pause = (point) => async (detail) => {
    for (let turns = Math.floor(random() * most); turns > 0; turns--)
      await new Promise(setImmediate);
    await also[point]?.(detail);
  };
  for (const store of stores)
    for (const point of ["transaction", "find", "aggregate"])
      store.before[point] = pause(point);
};

// What is wrong with the events of one store: nothing kept twice, and each
// root's numbers running from 0 with none missing.
export const violations = (events) => {
  const found = [];
  for (const field of ["hash", "nonce", "idempotency"]) {
    const seen = new Set();
    for (const event of events) {
      const value = field == "hash" ? event.hash : event.headers[field];
      if (seen.has(value)) found.push(`two events share the ${field} ${value}`);
      seen.add(value);
    }
  }
  const numbers = new Map();
  for (const { headers } of events)
    numbers.set(headers.root, [
      ...(numbers.get(headers.root) || []),
      headers.number,
    ]);
  for (const [root, held] of numbers) {
    const sorted = [...held].sort((a, b) => a - b);
    if (sorted.some((number, index) => number != index))
      found.push(`root ${root} holds the numbers ${sorted.join(", ")}`);
  }
  return found;
};

// Events one request writes to one store are written whole or not at all:
// what is wrong when a request wrote some of `actions` and not the rest.
export const apart = (events, actions) => {
  const written = new Map();
  for (const { headers, tx } of events)
    if (actions.includes(headers.action))
      written.set(tx.id, [...(written.get(tx.id) || []), headers.action]);
  return [...written]
    .filter(([, held]) => actions.some((action) => !held.includes(action)))
    .map(([id, held]) => `request ${id} wrote only ${held.join(", ")}`);
};
