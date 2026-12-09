// The authored journeys, and the gate on them. A journey orders hops that the
// model already holds. So every step has to be a step of its scenario, every
// hop an edge that is there, each hop has to start where an earlier one
// arrived, and what a hop says of waiting has to agree with how its edge is
// delivered. Whether the order is the true one cannot be checked here: the
// page calls every journey an authored trace.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export const JOURNEYS = "docs/architecture/journeys.yaml";

// What is outside the network. A hop to or from one names it by type.
const EXTERNALS = ["person", "mail server"];
// A hop the model has no edge for is one of these, with its line as evidence.
const AUTHORED = ["calls", "reads", "writes"];
// What waits for a hop. A write is waited for until it is committed and a
// call, route or read until it answers. An event delivered through Pub/Sub
// is waited for by nothing, unless the request that saved it runs its work
// too: the request then waits for its completion.
const WAITS = ["response", "commit", "completion", "nothing"];
const KEYS = [
  "edge",
  "external",
  "authored",
  "from",
  "to",
  "actions",
  "waitsFor",
  "condition",
  "why",
  "focus",
];

const said = (value) => typeof value == "string" && value.trim() != "";
const list = (value) => (Array.isArray(value) ? value : []);

// Returns { journeys, findings }. `components`, `edges`, `contracts` and
// `scenarios` are the model's, and `sources` its shown files by path.
export const readJourneys = (
  root,
  file,
  { components, edges, contracts, scenarios, sources }
) => {
  const findings = [];
  const full = path.join(root, file);
  if (!fs.existsSync(full))
    return { findings: [`${file}: is not there, so no journey can be shown`] };
  let authored;
  try {
    authored = parse(fs.readFileSync(full, "utf8")) || {};
  } catch {
    return { findings: [`${file}: does not parse`] };
  }
  const byId = new Map(components.map((c) => [c.id, c]));
  const edgeById = new Map(edges.map((e) => [e.id, e]));
  const ids = list(authored.journeys).map((j) => j?.id);

  const journeys = list(authored.journeys).map((journey = {}) => {
    const fail = (message) =>
      findings.push(`${file}: journey "${journey.id}": ${message}`);
    if (!/^[a-z0-9-]+$/.test(journey.id ?? ""))
      fail("its id is not lower-case letters, digits and dashes");
    if (ids.filter((id) => id == journey.id).length > 1)
      fail("is there more than once");
    for (const key of ["title", "wants", "ends"])
      if (!said(journey[key])) fail(`${key} has no text`);

    const scenario = scenarios.find((s) => s.file == journey.scenario);
    if (!scenario) fail(`its scenario ${journey.scenario} is not there`);
    const branches = list(journey.branches).map(({ id, title, ends } = {}) => {
      if (!said(id) || !said(title)) fail("a branch has no id or no title");
      return { id, title, ...(said(ends) && { ends }) };
    });
    for (const { id } of branches) {
      if (branches.filter((b) => b.id == id).length > 1)
        fail(`the branch "${id}" is there more than once`);
      if (!list(journey.steps).some((step) => step?.branch == id))
        fail(`the branch "${id}" has no step`);
    }

    const steps = list(journey.steps).map((step = {}) => {
      const at = (scenario?.steps || []).filter((s) => s.label == step.label);
      if (scenario && at.length != 1)
        fail(
          at.length
            ? `the step "${step.label}" names more than one step of ${scenario.file}`
            : `"${step.label}" is not a step of ${scenario.file}`
        );
      if (step.branch != undefined && !branches.some((b) => b.id == step.branch))
        fail(`the step "${step.label}" is of a branch "${step.branch}" that is not there`);

      // Where an earlier hop of this step arrived.
      const reached = new Set();
      // A list of hops written once and used in two steps comes nested.
      const hops = list(step.hops)
        .flat()
        .map((hop, index) => {
          const n = index + 1;
          const wrong = (message) =>
            fail(`step "${step.label}", hop ${n}: ${message}`);
          if (!hop || typeof hop != "object") {
            wrong("is not a hop");
            return {};
          }
          for (const key of Object.keys(hop))
            if (!KEYS.includes(key)) wrong(`a hop cannot say "${key}"`);
          if (["edge", "external", "authored"].filter((k) => k in hop).length != 1)
            wrong("is not one of an edge, an external or an authored hop");

          let out;
          if ("edge" in hop) {
            const edge = edgeById.get(hop.edge);
            if (!edge) {
              wrong(`the model has no edge ${hop.edge}`);
              return {};
            }
            if ("from" in hop || "to" in hop)
              wrong("an edge has its own ends, so the hop names none");
            // An event the edge does not list can still be named when its
            // action is worked out as the code runs: the writer has an event
            // for this store whose action the model could not read and whose
            // written-out part the name fits, and the store declares it. The
            // hop then says so, and needs a line to show for it.
            const unread = list(hop.actions).filter(
              (action) => !(edge.actions || []).includes(action)
            );
            for (const action of unread)
              if (
                edge.type != "writes" ||
                !(contracts[edge.from]?.unread || []).some(
                  ({ pattern, store }) =>
                    store == edge.to && new RegExp(`^${pattern}$`).test(action)
                ) ||
                !(contracts[edge.to]?.actions || []).includes(action)
              )
                wrong(`${hop.edge} has no event "${action}"`);
              else if (!("focus" in hop))
                wrong(`"${action}" is not read from the code, so the hop has no line to show for it`);
            out = {
              edge: edge.id,
              type: edge.type,
              from: edge.from,
              to: edge.to,
              mode: edge.mode,
              ...(edge.inline && { inline: edge.inline }),
              ...((hop.actions || edge.actions) && {
                actions: list(hop.actions || edge.actions),
              }),
              ...(unread.length && { unread }),
            };
          } else if ("external" in hop) {
            if (!EXTERNALS.includes(hop.external))
              wrong(`"${hop.external}" is not one of: ${EXTERNALS.join(", ")}`);
            const ends = ["from", "to"].filter((k) => k in hop);
            if (ends.length != 1 || !byId.has(hop[ends[0]])) {
              wrong("an external hop names one procedure, as its from or its to");
              return {};
            }
            const outside = `external:${hop.external}`;
            out = {
              external: hop.external,
              type: "external",
              from: hop.from ?? outside,
              to: hop.to ?? outside,
              mode: "external",
            };
          } else {
            if (!AUTHORED.includes(hop.authored))
              wrong(`"${hop.authored}" is not one of: ${AUTHORED.join(", ")}`);
            if (!byId.has(hop.from) || !byId.has(hop.to)) {
              wrong("an authored hop names two procedures, as its from and its to");
              return {};
            }
            if (edgeById.has(`${hop.authored}:${hop.from}>${hop.to}`))
              wrong(
                `the model has the edge ${hop.authored}:${hop.from}>${hop.to}, so the hop is that edge`
              );
            if (!("focus" in hop))
              wrong("an authored hop has no line to show for it");
            // A write is of events its store declares, each named.
            if (hop.authored == "writes") {
              const declared = contracts[hop.to]?.actions || [];
              if (byId.get(hop.to).kind != "event-store")
                wrong(`${hop.to} is not an event store, so nothing is written to it`);
              else if (!list(hop.actions).length)
                wrong("an authored write names the events it writes");
              for (const action of list(hop.actions))
                if (!declared.includes(action))
                  wrong(`${hop.to} declares no event "${action}"`);
            }
            out = {
              authored: true,
              type: hop.authored,
              from: hop.from,
              to: hop.to,
              mode: "sync",
              ...(hop.actions && { actions: list(hop.actions) }),
            };
          }

          // A step starts with the person's request. After that a hop starts
          // where an earlier one arrived.
          if (!index && !(out.external == "person" && byId.has(out.to)))
            wrong("a step starts with the person's request");
          if (index && byId.has(out.from) && !reached.has(out.from))
            wrong(`starts at ${out.from}, which no earlier hop of the step reached`);
          reached.add(out.from).add(out.to);

          // What it says of waiting, held to how the edge is delivered.
          const { waitsFor } = hop;
          const what = out.edge || "the hop";
          if (waitsFor != undefined && !WAITS.includes(waitsFor))
            wrong(`"${waitsFor}" is not one of: ${WAITS.join(", ")}`);
          else if (out.mode == "pubsub") {
            // Whether the request runs the work too is read from the code
            // of the command the event runs.
            const inline = (out.actions || []).every((action) =>
              (out.inline || []).includes(action)
            );
            const must = inline ? "completion" : "nothing";
            if (waitsFor != must)
              wrong(
                inline
                  ? `${what} is of work the request that saved the event runs too, so it waits for "completion"`
                  : `${what} is delivered through Pub/Sub and no request runs its work, so it waits for "nothing"`
              );
          } else if (waitsFor != undefined) {
            const must = out.type == "writes" ? "commit" : "response";
            if (waitsFor != must)
              wrong(
                `waits for "${waitsFor}", and ${what} is a ${out.type == "writes" ? "write" : "call"}, which is waited for as "${must}"`
              );
          }
          for (const key of ["condition", "why"])
            if (key in hop && !said(hop[key])) wrong(`${key} has no text`);

          // The lines to open: in the code that is run for an event, and
          // otherwise in the code the hop leaves from. Named by words that
          // are in that file once, so they move with the code.
          let focus;
          if ("focus" in hop) {
            const owner = byId.get(out.type == "subscribes" ? out.to : out.from);
            const source = owner && `${owner.dir}/main.js`;
            const raw = sources[source]?.raw;
            if (raw == undefined) wrong("has no code of its own to open");
            else {
              const lines = [].concat(hop.focus).map((words) => {
                const found = said(words) ? raw.split(words).length - 1 : 0;
                if (found != 1)
                  wrong(
                    found
                      ? `"${words}" is in ${source} more than once`
                      : `"${words}" is not in ${source}`
                  );
                return raw.slice(0, raw.indexOf(words)).split("\n").length;
              });
              if (lines.length > 2 || lines[1] < lines[0])
                wrong("a focus is one line, or a first and a last");
              focus = { file: source, lines: [lines[0], lines.at(-1)] };
            }
          }
          return {
            ...out,
            ...(waitsFor && { waitsFor }),
            ...(hop.condition && { condition: hop.condition }),
            ...(hop.why && { why: hop.why }),
            ...(focus && { focus }),
          };
        });
      if (!hops.length) fail(`the step "${step.label}" has no hops`);
      return {
        label: step.label,
        ...(at.length == 1 && { line: at[0].line }),
        ...(step.branch != undefined && { branch: step.branch }),
        hops,
      };
    });
    if (!steps.length) fail("has no steps");

    return {
      id: journey.id,
      title: journey.title,
      wants: journey.wants,
      ends: journey.ends,
      scenario: journey.scenario,
      branches,
      steps,
    };
  });
  if (authored.version !== 1) findings.push(`${file}: is not version 1`);
  return { findings, journeys: { file, list: journeys } };
};
