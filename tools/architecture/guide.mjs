// The authored words of the site's first page, and the gate on them: every
// procedure kind and every domain that is in scope is named exactly once,
// and nothing is named that is not there. A sentence here states a rule.
// What breaks a rule is said once, in `exceptions`, as a line for the page of
// the thing that breaks it. For the rules the model can read, the lines have
// to be of exactly the things that break them.
import fs from "node:fs";
import path from "node:path";
import { parse } from "yaml";

export const GUIDE = "docs/architecture/guide.yaml";

const said = (value) => typeof value == "string" && value.trim() != "";
const list = (value) =>
  Array.isArray(value) ? value.filter((v) => v && typeof v == "object") : [];

// Returns { guide, findings }. `kinds` and `groups` are the procedure kinds
// and the group ids that are in scope. `broken` gives, for each rule the
// model can read, the things that break it, and `things` every id a line
// can be on.
export const readGuide = (root, file, { kinds, groups, broken = {}, things = [] }) => {
  const findings = [];
  const fail = (message) => findings.push(`${file}: ${message}`);
  const full = path.join(root, file);
  if (!fs.existsSync(full)) {
    fail("is not there, so the first page has nothing to say");
    return { findings };
  }
  let guide;
  try {
    guide = parse(fs.readFileSync(full, "utf8")) || {};
  } catch {
    fail("does not parse");
    return { findings };
  }
  const text = (value, where) =>
    said(value) || fail(`${where} has no text`);
  text(guide.intro, "intro");
  text(guide.person, "person");
  for (const key of ["what", "shape", "keeps", "follow"])
    text(guide.next?.[key], `next.${key}`);

  // Each thing in scope once, and nothing else.
  const once = (named, real, what) => {
    for (const name of new Set(named)) {
      if (!real.includes(name)) fail(`names the ${what} "${name}", which is not there`);
      else if (named.filter((n) => n == name).length > 1)
        fail(`names the ${what} "${name}" more than once`);
    }
    for (const name of real)
      if (!named.includes(name)) fail(`says nothing of the ${what} "${name}"`);
  };
  const steps = [
    ...list(guide.request),
    ...list(guide.ways).flatMap((way) => {
      text(way?.title, "a way out");
      return list(way?.steps);
    }),
  ];
  for (const step of steps) text(step?.text, `the kind "${step?.kind}"`);
  once(steps.map((s) => s?.kind), kinds, "kind");
  const domains = list(guide.groups).flatMap((group) => {
    text(group?.title, "a group");
    text(group?.text, `the group "${group?.title}"`);
    return list(group?.domains);
  });
  for (const domain of domains) text(domain?.text, `the domain "${domain?.id}"`);
  once(domains.map((d) => d?.id), groups, "domain");

  // Each exception is a line on one thing. One with a `rule` is of a thing
  // the model says breaks that rule, and every such thing has its line.
  const exceptions = list(guide.exceptions);
  for (const { on, rule, text: line, ...more } of exceptions) {
    const where = `the exception on "${on}"`;
    text(line, where);
    for (const key of Object.keys(more)) fail(`${where} has "${key}", which is not one of: on, rule, text`);
    if (!things.includes(on)) fail(`has an exception on "${on}", which is not there`);
    else if (rule != undefined && !(rule in broken))
      fail(`${where} names the rule "${rule}", which is not one of: ${Object.keys(broken).join(", ")}`);
    else if (rule != undefined && !broken[rule].includes(on))
      fail(`${where} is of the rule "${rule}", which "${on}" keeps`);
  }
  for (const [rule, ids] of Object.entries(broken))
    for (const id of ids) {
      const lines = exceptions.filter((e) => e.rule == rule && e.on == id).length;
      if (lines != 1)
        fail(`"${id}" breaks the rule "${rule}" and has ${lines ? "more than one line" : "no line"} in exceptions that says so`);
    }

  const step = ({ kind, text }) => ({ kind, text });
  return {
    findings,
    guide: {
      file,
      intro: guide.intro,
      next: guide.next || {},
      person: guide.person,
      request: list(guide.request).map(step),
      ways: list(guide.ways).map((way) => ({
        title: way.title,
        steps: list(way.steps).map(step),
      })),
      groups: list(guide.groups).map((group) => ({
        title: group.title,
        text: group.text,
        domains: list(group.domains).map(({ id, text }) => ({ id, text })),
      })),
      exceptions: exceptions.map(({ on, rule, text }) => ({ on, ...(rule && { rule }), text })),
    },
  };
};
