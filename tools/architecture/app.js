// The architecture page. It draws what the generator worked out and decides
// nothing itself: every node, edge, position and line of code comes from the
// data beside it. No network, no storage.
"use strict";
(() => {
  const D = JSON.parse(document.getElementById("architecture-data").textContent);
  const SVG = document.getElementById("ns").namespaceURI;
  const view = document.getElementById("view");
  const drawer = document.getElementById("drawer");
  const crumbs = document.getElementById("crumbs");
  const byId = new Map(D.components.map((c) => [c.id, c]));
  const byDir = new Map(D.components.map((c) => [c.dir, c]));
  const groups = new Map(D.groups.map((g) => [g.id, g]));
  const ownerOf = new Map(
    D.components.flatMap((c) => c.sources.map((file) => [file, c]))
  );
  let showAll = false;

  // Elements. Children are nodes or text; nothing is parsed as markup.
  const make = (ns) => (tag, attrs = {}, ...children) => {
    const el = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    for (const [key, value] of Object.entries(attrs))
      if (value != undefined && value !== false) el.setAttribute(key, value === true ? "" : value);
    for (const child of children.flat(Infinity))
      if (child != undefined && child !== false)
        el.append(child.nodeType ? child : document.createTextNode(String(child)));
    return el;
  };
  const h = make();
  const s = make(SVG);

  const KIND = {
    "command-gateway": "command gateway",
    "fact-gateway": "fact gateway",
    "view-gateway": "view gateway",
    command: "command",
    fact: "fact",
    "event-store": "event store",
    "view-store": "view store",
    "view-composite": "view composite",
    projection: "projection",
    job: "job",
  };
  const EDGE = {
    routes: "routes to",
    calls: "calls",
    reads: "reads",
    writes: "writes",
    subscribes: "delivers events to",
  };
  const MODE = {
    sync: "in the same request",
    "sync-unspecified": "called directly; whether it waits is not stated in the wiring",
    pubsub: "after the write, through Pub/Sub",
  };

  const link = (href, text, cls) => h("a", { href, class: cls }, text);
  const toGroup = (id) => `#/domain/${id}`;
  const toKind = (kind) => `#/kind/${kind}`;
  const many = (n, word) => `${n} ${word}${n == 1 ? "" : "s"}`;
  const inView = (c) => showAll || c.scope == "in";
  const toProcedure = (id) => `#/procedure/${encodeURIComponent(id)}`;
  const toCode = (file, line) => `#/code/${file}${line ? `?line=${line}` : ""}`;
  const badge = (kind) =>
    h("span", { class: `badge ${kind}`, title: kind == "derived" ? "Read from the source by the generator" : "Written by a person, and reviewed like any prose" }, kind);
  const title = (c) =>
    [c.service, c.domain, c.context, c.kind.endsWith("gateway") || c.kind == "event-store" ? undefined : c.name]
      .filter(Boolean)
      .join(" ");

  // Prose with `code` in it. A path of a procedure or of a shown file links.
  const prose = (text = "") =>
    text.split("`").map((part, i) => {
      if (i % 2 == 0) return part;
      const [dir] = part.split("#");
      if (byDir.has(dir)) return link(toProcedure(byDir.get(dir).id), part, "code");
      if (D.sources[part]) return link(toCode(part), part, "code");
      return h("code", {}, part);
    });

  // A curve through the points the layout gave.
  const curve = (points) => {
    const [first, ...rest] = points;
    let d = `M${first[0]},${first[1]}`;
    for (let i = 0; i < rest.length - 1; i++) {
      const [a, b] = [rest[i], rest[i + 1]];
      d += ` Q${a[0]},${a[1]} ${(a[0] + b[0]) / 2},${(a[1] + b[1]) / 2}`;
    }
    const last = rest[rest.length - 1];
    return `${d} L${last[0]},${last[1]}`;
  };
  const markers = () =>
    s(
      "defs",
      {},
      Object.keys(EDGE).concat("link", "external").map((type) =>
        s(
          "marker",
          { id: `arrow-${type}`, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" },
          s("path", { d: "M0,1 L10,5 L0,9 Z", class: `arrow e-${type}` })
        )
      )
    );
  const canvas = (layout, label, ...children) =>
    h(
      "div",
      { class: "canvas" },
      s(
        "svg",
        { viewBox: `0 0 ${layout.width} ${layout.height}`, width: layout.width, height: layout.height, role: "group", "aria-label": label },
        markers(),
        ...children
      )
    );

  // Start here: what to know first, and what each thing leads to.
  const G = D.guide;
  const step = (number, heading, kind, next, ...body) =>
    h(
      "section",
      { class: "step" },
      h("h2", {}, h("span", { class: "num", "aria-hidden": "true" }, number), `${heading} `, kind && badge(kind)),
      ...body,
      next && h("p", { class: "next" }, h("span", { "aria-hidden": "true" }, "↓ "), next)
    );
  const arrow = () => h("span", { class: "to", "aria-hidden": "true" }, "→");
  // What breaks a rule the first page states, as a line on the page of the
  // thing that breaks it: a domain, a procedure, or a route of a gateway.
  const exceptionsOn = (id) =>
    G.exceptions
      .filter((e) => e.on.split("#")[0] == id)
      .map((e) => h("p", { class: "exception" }, h("b", {}, "Exception"), " ", e.text));
  // The kind an exception is counted with: its procedure's, or the event
  // store a domain goes without.
  const exceptionsOf = (kind) =>
    G.exceptions.filter((e) => (byId.get(e.on.split("#")[0])?.kind || (e.rule == "event-store" && "event-store")) == kind);
  const stage = ({ kind, text }) =>
    h(
      "a",
      { class: `stage k-${kind}`, href: toKind(kind) },
      h("strong", {}, KIND[kind]),
      h("small", {}, `${D.components.filter((c) => c.kind == kind && inView(c)).length} here`, exceptionsOf(kind).length > 0 && `, ${many(exceptionsOf(kind).length, "exception")}`),
      h("span", {}, text)
    );
  const start = () => {
    const of = (id) => D.components.filter((c) => c.group == id);
    const counts = (id) =>
      D.kinds
        .map((kind) => [kind, of(id).filter((c) => c.kind == kind).length])
        .filter(([, n]) => n)
        .map(([kind, n]) => many(n, KIND[kind]))
        .join(", ");
    return [
      h("section", { class: "lede" }, h("h1", {}, "Start here"), h("p", {}, "Five things, in the order to read them.")),
      step(1, "What this is", "authored", G.next.what, h("p", { class: "big" }, G.intro)),
      step(
        2,
        "The kinds of procedure",
        "authored",
        G.next.shape,
        h("p", {}, `These are the network's ${G.request.length + G.ways.flatMap((way) => way.steps).length} kinds of procedure, in the order this site reads them. Each domain uses the ones it needs. Open a kind to list every procedure of it and every exception to what is said of it.`),
        h(
          "div",
          { class: "strip" },
          h("div", { class: "stage person" }, h("strong", {}, "person"), h("span", {}, G.person)),
          G.request.map((s) => [arrow(), stage(s)]),
          h(
            "div",
            { class: "ways" },
            G.ways.map((way) => h("div", { class: "way" }, h("p", { class: "title" }, way.title), h("div", { class: "strip" }, way.steps.map((s) => [arrow(), stage(s)]))))
          )
        )
      ),
      step(
        3,
        "What the network keeps",
        "authored",
        G.next.keeps,
        G.groups.map((group, i) =>
          h(
            "div",
            { class: "group" },
            h("h3", {}, `${String.fromCharCode(97 + i)}. ${group.title}`),
            h("p", { class: "muted" }, group.text),
            h(
              "div",
              { class: "domains" },
              group.domains.map(({ id, text }) =>
                h("a", { class: `domain f-${id.split("/")[0]}`, href: toGroup(id) }, h("strong", {}, groups.get(id).title), h("span", {}, text), exceptionsOn(id), h("small", {}, counts(id)))
              )
            )
          )
        )
      ),
      step(
        4,
        "Follow a request",
        undefined,
        G.next.follow,
        h("p", {}, `${many(J.length, "journey")}, each one thing a person sets out to do, traced hop by hop through the parts above. Start with the first. `, trace()),
        h(
          "div",
          { class: "domains" },
          J.map((j) => h("a", { class: "domain", href: toJourney(j) }, h("strong", {}, j.title), h("span", {}, j.wants), h("small", {}, proves(j), j.branches.length > 0 && ` ${j.branches.length} branches: ${j.branches.map((b) => b.title).join(", ")}.`)))
        ),
        h("h3", {}, "Every scenario ", badge("derived")),
        h("p", { class: "muted" }, "The end-to-end scenarios the running network is checked with, each as the steps it takes, in its own words. Only the journeys above are traced."),
        D.scenarios.map((scenario) =>
          h("details", { class: "scenario" }, h("summary", {}, h("strong", {}, scenario.title), ` ${many(scenario.steps.length, "step")}`), h("p", { class: "muted" }, h("code", {}, scenario.file)), h("ol", {}, scenario.steps.map((s) => h("li", {}, s.label))))
        )
      ),
      step(5, "The whole map", undefined, undefined, h("p", {}, link("#/atlas", "The whole map"), ": every connection at once, for when you know the parts.")),
    ];
  };

  // Every procedure of one kind, by domain.
  const kindList = (kind) => {
    if (!D.kinds.includes(kind)) return missing(`No kind of procedure is called ${kind}.`);
    const said = [...G.request, ...G.ways.flatMap((way) => way.steps)].find((s) => s.kind == kind);
    const all = D.components.filter((c) => c.kind == kind && inView(c));
    return [
      h("section", { class: "lede" }, h("p", { class: "kind" }, "kind of procedure"), h("h1", {}, KIND[kind]), said && h("p", {}, said.text, " ", badge("authored")), h("p", { class: "muted" }, `${many(all.length, "procedure")} of this kind. `, badge("derived")),
        exceptionsOf(kind).length > 0 && h("p", {}, `${many(exceptionsOf(kind).length, "exception")}, each said on its own page: `, [...new Set(exceptionsOf(kind).map((e) => e.on.split("#")[0]))].map((id, i) => [i ? ", " : "", groups.has(id) ? link(toGroup(id), groups.get(id).title) : ref(id)]), ".")),
      h(
        "div",
        { class: "cards" },
        D.groups
          .filter((g) => all.some((c) => c.group == g.id))
          .map((g) =>
            h("section", { class: "card" }, h("h2", {}, link(toGroup(g.id), g.title)), h("ul", {}, all.filter((c) => c.group == g.id).map((c) => h("li", {}, link(toProcedure(c.id), c.kind.endsWith("gateway") || c.kind == "event-store" ? KIND[c.kind] : c.name)))))
          )
      ),
    ];
  };

  // Atlas: the whole network, one box to a domain. The box is the size the
  // layout was worked out for, so every line ends on its edge.
  const BOX = [180, 60];
  const box = (group, [x, y], count) =>
    s(
      "a",
      { href: toGroup(group.id), class: `box f-${group.id.split("/")[0]} ${group.scope == "out" ? "out" : ""}`, "aria-label": `${group.title}, ${count} procedures` },
      s("rect", { x: x - BOX[0] / 2, y: y - BOX[1] / 2, width: BOX[0], height: BOX[1] }),
      s("text", { class: "name", x, y: y - 3 }, group.title),
      s("text", { class: "count", x, y: y + 16 }, `${count} ${count == 1 ? "procedure" : "procedures"}`)
    );
  const atlas = () => {
    const layout = D.layouts[showAll ? "atlas-all" : "atlas"];
    const counts = new Map();
    for (const c of D.components) counts.set(c.group, (counts.get(c.group) || 0) + 1);
    const total = D.components.filter((c) => showAll || c.scope == "in").length;
    return [
      h(
        "section",
        { class: "lede" },
        h("h1", {}, "The whole network"),
        h(
          "p",
          {},
          `${total} procedures in ${Object.keys(layout.nodes).length} domains. Each box is a domain, with how many procedures it holds. A line is every call, read, write and delivered event between two domains. Open a domain to see inside it.`
        )
      ),
      canvas(
        layout,
        "The whole network",
        layout.links.map((l) =>
          s(
            "a",
            { href: `${toGroup(l.from)}?with=${l.to}`, "aria-label": `${l.count} interactions from ${groups.get(l.from).title} to ${groups.get(l.to).title}` },
            s("path", { class: "edge e-link", d: curve(layout.edges[l.id]), "stroke-width": Math.min(1 + l.count / 3, 6), "marker-end": "url(#arrow-link)" }),
            s("path", { class: "hit", d: curve(layout.edges[l.id]) })
          )
        ),
        Object.entries(layout.nodes).map(([id, at]) => box(groups.get(id), at, counts.get(id)))
      ),
    ];
  };

  // Where an edge was read from.
  const readFrom = (edge) =>
    h(
      "ul",
      {},
      edge.evidence.map((e) =>
        h("li", {}, D.sources[e.file] ? link(toCode(e.file), e.file, "code") : h("code", {}, e.file), h("br"), h("span", { class: "muted" }, e.selector))
      )
    );

  // Evidence for one edge, in the drawer.
  const openDrawer = (edge) => {
    const [from, to] = [byId.get(edge.from), byId.get(edge.to)];
    drawer.replaceChildren(
      h("button", { class: "close", type: "button", "aria-label": "Close" }, "Close"),
      h("h2", {}, badge("derived"), ` ${EDGE[edge.type]}`),
      h("p", {}, link(toProcedure(from.id), from.id), ` ${edge.label} `, link(toProcedure(to.id), to.id)),
      edge.actions && h("p", {}, "Events: ", edge.actions.map((a, i) => [i ? ", " : "", h("code", {}, a)])),
      h("p", { class: "muted" }, MODE[edge.mode] || edge.mode),
      h("h3", {}, "Read from"),
      readFrom(edge)
    );
    drawer.hidden = false;
    drawer.querySelector(".close").addEventListener("click", () => (drawer.hidden = true));
    drawer.querySelector(".close").focus();
  };

  const legend = () =>
    h(
      "ul",
      { class: "legend" },
      Object.entries(EDGE).map(([type, text]) =>
        h("li", {}, s("svg", { viewBox: "0 0 40 10", width: 40, height: 10, "aria-hidden": "true" }, s("path", { class: `edge e-${type}`, d: "M2,5 L38,5" })), text)
      ),
      h("li", { class: "muted" }, "A gateway's authorization checks are listed on its page and not drawn.")
    );

  // Neighborhood: one domain, and what it touches.
  const neighborhood = (id, query) => {
    const group = groups.get(id);
    if (!group) return missing(`No domain is called ${id}.`);
    if (group.scope == "out") setScope(true);
    const layout = D.layouts[`group:${id}`];
    const drawn = D.edges.filter((e) => layout.edges[e.id]);
    const withGroup = query.get("with");
    const node = (c, [x, y]) =>
      s(
        "a",
        { href: toProcedure(c.id), class: `node k-${c.kind} ${c.group == id ? "" : "ghost"}`, "aria-label": `${KIND[c.kind]} ${title(c)}` },
        s("rect", { x: x - 100, y: y - 23, width: 200, height: 46 }),
        s("circle", { class: "dot", cx: x - 80, cy: y, r: 6 }),
        s("text", { class: "name", x: x - 66, y: y - 2 }, c.kind.endsWith("gateway") ? KIND[c.kind] : c.name),
        s("text", { class: "tag", x: x - 66, y: y + 13 }, c.group != id ? `${KIND[c.kind]} in ${groups.get(c.group).title}` : D.contracts[c.id].routes ? many(D.contracts[c.id].routes.length, "route") : KIND[c.kind])
      );
    return [
      h(
        "section",
        { class: "lede" },
        h("h1", {}, group.title),
        h(
          "p",
          {},
          `${many(D.components.filter((c) => c.group == id).length, "procedure")}, in columns by kind, in the order this site reads them.${layout.others ? " Below the line, faint, are the procedures of other domains that these touch." : ""} Open a procedure for its contract, or a line for where it was read from.`
        ),
        exceptionsOn(id),
        withGroup && groups.has(withGroup) && h("p", { class: "muted" }, `Lines to and from ${groups.get(withGroup).title} are picked out. `, link(toGroup(id), "Show all alike"))
      ),
      canvas(
        layout,
        group.title,
        drawn.map((e) => {
          const picked = !withGroup || [byId.get(e.from).group, byId.get(e.to).group].includes(withGroup);
          const a = s(
            "a",
            { href: "#", class: picked ? "" : "dim", "aria-label": `${e.from} ${e.label} ${e.to}` },
            s("path", { class: `edge e-${e.type}`, d: curve(layout.edges[e.id]), "marker-end": `url(#arrow-${e.type})` }),
            s("path", { class: "hit", d: curve(layout.edges[e.id]) })
          );
          a.addEventListener("click", (event) => {
            event.preventDefault();
            openDrawer(e);
          });
          return a;
        }),
        layout.columns.map(({ kind, x }) => s("a", { href: toKind(kind) }, s("text", { class: "column", x, y: 22 }, `${KIND[kind]}s`))),
        layout.others && [
          s("path", { class: "others", d: `M0,${layout.others} L${layout.width},${layout.others}` }),
          s("text", { class: "note", x: 30, y: layout.others - 6 }, "touched in other domains"),
        ],
        Object.entries(layout.nodes).map(([cid, at]) => node(byId.get(cid), at))
      ),
      legend(),
    ];
  };

  // Contract: one procedure.
  const card = (heading, kind, ...body) =>
    body.flat(Infinity).some(Boolean) && h("section", { class: "card" }, h("h2", {}, heading, " ", kind && badge(kind)), ...body);
  const table = (head, rows) =>
    h("table", {}, h("thead", {}, h("tr", {}, head.map((t) => h("th", {}, t)))), h("tbody", {}, rows.map((row) => h("tr", {}, row.map((cell) => h("td", {}, cell))))));
  const ref = (id) => link(toProcedure(id), id);
  const shape = (value) => h("pre", { class: "shape" }, JSON.stringify(value, null, 2));

  // What a procedure's contract says, in the pieces more than one page shows.
  const routeRow = (r) => [
    h("code", {}, r.name),
    r.protection,
    (r.privileges ?? r.permissions) ? [].concat(r.privileges ?? r.permissions).join(", ") : "",
    [r.context, r.subject && `subject ${r.subject}`, r.key && `token signed with the ${r.key} key`, r.root === true && "needs a root", r.root === false && "takes no root", r.vouched === true && "vouched", r.vouched === false && "not vouched", r.basic && "takes Basic credentials", r.passedTo && `passed to ${r.passedTo}`, r.local && "served by the gateway itself"].filter(Boolean).join(", "),
  ];
  const inputOf = (k) => [
    k.root === true && h("p", {}, "Needs a ", h("code", {}, "root"), ": the one thing it acts on."),
    k.root === false && h("p", {}, "Takes no ", h("code", {}, "root"), "."),
    k.contexts && h("p", {}, "Needs in the token: ", k.contexts.map((x, i) => [i ? ", " : "", h("code", {}, x)])),
    typeof k.payload == "string" && h("p", {}, "Payload: ", h("code", {}, k.payload), ", with no fields named."),
    k.payload && typeof k.payload == "object" && Object.keys(k.payload).length > 0 && table(["Field", "Type", "Optional"], Object.entries(k.payload).map(([name, f]) => [h("code", {}, name), typeof f == "object" && f ? String(f.type ?? "object") : String(f), typeof f == "object" && f && f.optional ? "yes" : "no"])),
  ];
  const answersOf = (k) => [
    k.responseShapes && h("p", { class: "muted" }, "Field names and types of the answers the build's tests expect, with the values left out. Examples, not every answer there can be."),
    k.responseShapes && k.responseShapes.map(shape),
  ];
  const parts = (b, names) =>
    h("dl", {}, names.filter((part) => b.parts[part]).map((part) => [h("dt", {}, part == "Failure" ? "Errors and failure" : part), h("dd", {}, prose(b.parts[part]))]));

  const BEHAVIOUR = ["Caller", "Input", "Preconditions", "Result", "Events", "Timing", "Idempotency", "Concurrency", "Failure", "Assumed", "Tests"];
  const contract = (id) => {
    const c = byId.get(id);
    if (!c) return missing(`No procedure is called ${id}.`);
    if (c.scope == "out") setScope(true);
    const k = D.contracts[id];
    const out = D.edges.filter((e) => e.from == id);
    const into = D.edges.filter((e) => e.to == id);
    const publicRoutes = D.components.flatMap((g) =>
      (D.contracts[g.id].routes || []).filter((r) => r.target == id).map((r) => ({ ...r, gateway: g.id }))
    );
    const edgeList = (edges, other) =>
      h(
        "ul",
        { class: "edges" },
        edges.map((e) => {
          const more = h("button", { type: "button", class: "why" }, "where from");
          more.addEventListener("click", () => openDrawer(e));
          return h("li", {}, h("span", { class: `pip e-${e.type}` }), other == "to" ? [`${e.label} `, ref(e.to)] : [ref(e.from), ` ${e.label} this`], e.actions ? ` (${e.actions.join(", ")})` : "", " ", more);
        })
      );
    const b = k.behaviour;
    return [
      h(
        "section",
        { class: `lede k-${c.kind}` },
        h("p", { class: "kind" }, KIND[c.kind], c.scope == "out" && " (out of scope: not checked, source not shown)"),
        h("h1", {}, title(c) || c.id),
        h("p", { class: "muted" }, h("code", {}, c.id), " in ", h("code", {}, c.dir)),
        exceptionsOn(id)
      ),
      h(
        "div",
        { class: "cards" },
        card(
          "Reached by",
          "derived",
          publicRoutes.length > 0 &&
            table(["Gateway", "Route", "Protection", "Privileges", "Also"], publicRoutes.map((r) => [ref(r.gateway), ...routeRow(r)]))
        ),
        card(
          "Routes",
          "derived",
          k.routes && table(["Route", "To", "Protection", "Privileges", "Also"], k.routes.map((r) => { const [name, ...rest] = routeRow(r); return [name, r.target ? ref(r.target) : "", ...rest]; }))
        ),
        card(
          "Input",
          "derived",
          inputOf(k)
        ),
        card(
          "Events",
          "derived",
          k.actions && h("p", {}, "Holds: ", k.actions.map((a, i) => [i ? ", " : "", h("code", {}, a)])),
          k.emits && k.emits.length > 0 && h("ul", {}, k.emits.map((e) => h("li", {}, "writes ", h("code", {}, e.action), " to ", ref(e.store)))),
          k.carries && k.carries.length > 0 && h("ul", {}, k.carries.map((e) => h("li", {}, "hands ", h("code", {}, e.action), ", an event for ", ref(e.store), ", to another command and does not write it"))),
          k.undeclared && k.undeclared.length > 0 && h("ul", {}, k.undeclared.map((e) => h("li", { class: "muted" }, "writes ", h("code", {}, e.action), " to ", h("code", {}, e.store), ": not declared by the store"))),
          k.emitsUnread > 0 && h("p", { class: "muted" }, k.emitsUnread == 1 ? "1 more written event has an action, domain or service that is worked out when the command runs, so it is not listed." : `${k.emitsUnread} more written events have an action, domain or service that is worked out when the command runs, so they are not listed.`),
          k.consumes.length > 0 && h("ul", {}, k.consumes.map((e) => h("li", {}, "runs on ", h("code", {}, e.action), " from ", ref(e.store)))),
          k.schema && [h("h3", {}, "What the store keeps"), shape(k.schema)]
        ),
        card("Uses", "derived", out.length > 0 && edgeList(out, "to"), k.missing.length > 0 && h("p", { class: "muted" }, `Not in this repository: ${k.missing.join(", ")}.`)),
        card("Used by", "derived", into.length > 0 && edgeList(into, "from")),
        card(
          "Behaviour",
          "authored",
          b && h("p", { class: "muted" }, "From ", h("code", {}, b.file), ". Reviewed, not measured."),
          b && parts(b, BEHAVIOUR),
          b && b.risks.map((r) => h("details", {}, h("summary", {}, `Risk: ${r.section}`), h("p", { class: "muted" }, h("code", {}, r.file)), h("div", { class: "risk" }, r.text.split(/\n\s*\n/).map((p) => h("p", {}, prose(p))))))
        ),
        card(
          "Answers seen in tests",
          "derived",
          answersOf(k)
        ),
        card(
          "Code",
          "derived",
          c.sources.length > 0 && h("ul", { class: "files" }, c.sources.map((file) => h("li", {}, link(toCode(file), file.slice(c.dir.length + 1), "code")))),
          c.scope == "in" && c.sources.length == 0 && h("p", { class: "muted" }, "This kind of procedure is all framework: it has no code of its own here.")
        )
      ),
    ];
  };

  // Runtime: the file itself.
  const code = (file, query) => {
    const source = D.sources[file];
    if (!source) return missing(`${file} is not a file shown here.`);
    const c = ownerOf.get(file);
    const lines = source.raw.split("\n").length - (source.raw.endsWith("\n") ? 1 : 0);
    // One line, or a first and a last.
    const [first, last = first] = (query.get("line") || "").split("-").map(Number);
    const pre = h("pre", { class: `source language-${source.language}`, tabindex: 0 });
    // Made by the generator from the file, and checked to read back as it.
    pre.innerHTML = source.html;
    const gutter = h(
      "ol",
      { class: "gutter", "aria-hidden": "true" },
      Array.from({ length: lines }, (_, i) => h("li", { id: `L${i + 1}`, class: i + 1 >= first && i + 1 <= last ? "focus" : "" }, link(toCode(file, i + 1), i + 1)))
    );
    return [
      h(
        "section",
        { class: "lede" },
        h("p", { class: "kind" }, "code, exactly as in the repository ", badge("derived")),
        h("h1", {}, file.slice(c.dir.length + 1)),
        h("p", { class: "muted" }, h("code", {}, file), `, ${lines} lines, sha256 ${source.sha256.slice(0, 12)}`),
        h("nav", { class: "tabs", "aria-label": "Files of this procedure" }, c.sources.map((f) => link(toCode(f), f.slice(c.dir.length + 1), f == file ? "tab on" : "tab")))
      ),
      h("div", { class: "codebox" }, gutter, pre),
    ];
  };

  // Journeys: what a person does, as the hops their requests take, in order.
  // The order is authored. Everything shown beside a hop is read from the
  // contracts, edges and code the rest of the page shows.
  const J = D.journeys ? D.journeys.list : [];
  const LANE = 91;
  const WAIT = {
    response: "waits for the answer",
    commit: "waits for the write",
    completion: "the request waits for this work",
    nothing: "nobody waits",
  };
  const toJourney = (j, branch, n) =>
    `#/journey/${j.id}${n ? `/hop/${n}` : ""}${branch ? `?branch=${branch}` : ""}`;
  const branchOf = (j, query) =>
    (j.branches.find((b) => b.id == query.get("branch")) || j.branches[0])?.id;
  // The hops of one branch, in order, each with the step it is of.
  const hopsOf = (j, branch) =>
    j.steps.filter((step) => !step.branch || step.branch == branch).flatMap((step) => step.hops.map((hop) => ({ ...hop, step })));
  // How many hops from the start every branch has alike.
  const alike = (j) => {
    const all = j.branches.map((b) => hopsOf(j, b.id).map(({ step, ...hop }) => JSON.stringify(hop)));
    let n = 0;
    while (all.length > 1 && all.every((hops) => hops[n] != undefined && hops[n] == all[0][n])) n++;
    return n;
  };
  // A lane's name: a procedure as the behaviour document writes it, or what
  // is outside.
  const laneName = (id) => {
    const c = byId.get(id);
    if (!c) return id == "external:person" ? "person" : id.replace("external:", "");
    return c.kind == "command" ? `${c.domain}.${c.name}` : c.kind == "event-store" ? `${c.service}.${c.domain} store` : `${c.service}.${c.domain} gateway`;
  };
  const named = (id) => {
    const c = byId.get(id);
    return !c || c.kind != "command" ? `the ${laneName(id)}` : h("code", {}, laneName(id));
  };
  const events = (hop) => (hop.actions || []).map((a, i, all) => [i ? (i == all.length - 1 ? " and " : ", ") : "", h("code", {}, a)]);
  // What a hop is, in words made from its edge.
  const says = (hop) => {
    const [a, b] = [named(hop.from), named(hop.to)];
    const first = typeof a == "string" ? a.replace(/^t/, "T") : a;
    if (hop.external == "person") return byId.has(hop.to) ? ["The person sends a request to ", b, "."] : [first, " answers the person."];
    if (hop.external) return [first, ` hands the mail to the ${hop.external}.`];
    if (hop.type == "routes") return [first, " passes the request to ", b, "."];
    if (hop.type == "subscribes") return ["Saving ", events(hop), " in ", a, " runs ", b, "."];
    if (hop.type == "writes") return [first, " writes ", events(hop), " to ", b, "."];
    return [first, hop.type == "reads" ? " reads " : " calls ", b, "."];
  };
  const trace = () => h("span", { class: "badge authored", title: "A person chose and ordered these hops. Each hop is checked against the model, and the order is reviewed, not measured." }, "authored trace");
  const proves = (j, branch) => {
    const steps = j.steps.filter((step) => !branch || !step.branch || step.branch == branch);
    return ["Proved by ", many(steps.length, "step"), " of ", h("code", {}, j.scenario), "."];
  };

  const journey = (id, query) => {
    const j = J.find((x) => x.id == id);
    if (!j) return missing(`No journey is called ${id}.`);
    const branch = branchOf(j, query);
    const picked = j.branches.find((b) => b.id == branch);
    const hops = hopsOf(j, branch);
    const shared = alike(j);
    // Each request the person sends has lanes of its own: whoever takes part
    // from that request until the next.
    const asks = (hop) => hop.external == "person" && byId.has(hop.to);
    let lanes, width;
    const x = (lane) => lanes.indexOf(lane) * LANE + LANE / 2;
    const heads = () =>
      h(
        "div",
        { class: "row heads", "aria-hidden": "true" },
        h("div", { class: "words" }),
        lanes.map((lane) => {
          const c = byId.get(lane);
          return h("div", { class: `lane ${c ? `k-${c.kind}` : "outside"}` }, h("strong", {}, laneName(lane).replace(/[.-]/g, "$&\u200b")), h("small", {}, c ? KIND[c.kind] : "outside the network"));
        })
      );
    const rows = [];
    hops.forEach((hop, i) => {
      const n = i + 1;
      if (hop.step != hops[i - 1]?.step) rows.push(h("div", { class: "row aside" }, h("p", {}, h("span", { class: "muted" }, "Scenario step "), `"${hop.step.label}"`)));
      if (shared && shared < hops.length && (i == 0 || i == shared))
        rows.push(h("div", { class: "row aside" }, h("p", { class: "muted" }, i ? "From here the branches differ." : `Hops 1 to ${shared} are the same in every branch.`)));
      if (asks(hop)) {
        const next = hops.findIndex((later, at) => at > i && asks(later));
        lanes = [...new Set(hops.slice(i, next < 0 ? undefined : next).flatMap((part) => [part.from, part.to]))];
        width = lanes.length * LANE;
        rows.push(heads());
      }
      const [from, to] = [x(hop.from), x(hop.to)];
      const side = Math.sign(to - from);
      rows.push(
        h(
          "a",
          { class: "row hop", href: toJourney(j, branch, n) },
          h(
            "div",
            { class: "words" },
            h("span", { class: "num" }, n),
            h(
              "div",
              {},
              h("p", { class: "says" }, says(hop), hop.condition && h("em", {}, ` When ${hop.condition}.`)),
              hop.why && h("p", { class: "because" }, prose(hop.why)),
              h("p", { class: "tags" }, hop.waitsFor && h("span", { class: `tag w-${hop.waitsFor}` }, WAIT[hop.waitsFor]), (hop.authored || hop.unread) && h("span", { class: "tag" }, hop.authored ? "not in the model" : "event not read from the code"))
            )
          ),
          h(
            "div",
            { class: "lanes" },
            s("svg", { class: "life", viewBox: `0 0 ${width} 10`, width, height: 10, preserveAspectRatio: "none", "aria-hidden": "true" }, lanes.map((lane) => s("path", { d: `M${x(lane)},0 L${x(lane)},10` }))),
            s(
              "svg",
              { viewBox: `0 0 ${width} 44`, width, height: 44, "aria-hidden": "true" },
              // Each end is named, so a row reads alone once the lane heads have scrolled away.
              s("text", { class: "end", x: from, y: 11 }, laneName(hop.from)),
              s("path", { class: `edge e-${hop.type}`, d: `M${from},22 L${to - side * 4},22`, "marker-end": `url(#arrow-${hop.type})` }),
              s("rect", { class: `arrow e-${hop.type}`, x: from - 4, y: 18, width: 8, height: 8 }),
              s("text", { class: "end", x: to, y: 40 }, laneName(hop.to))
            )
          )
        )
      );
    });
    return [
      h(
        "section",
        { class: "lede" },
        h("p", { class: "kind" }, "journey ", trace()),
        h("h1", {}, j.title),
        h("dl", { class: "aim" }, h("dt", {}, "What they want"), h("dd", {}, j.wants), h("dt", {}, "What they end up with"), h("dd", {}, picked?.ends || j.ends)),
        h("p", { class: "muted" }, proves(j, branch), " A scenario step can check more than is traced here, such as answers that refuse."),
        j.branches.length > 0 && h("nav", { class: "tabs", "aria-label": "Branches of this journey" }, j.branches.map((b) => link(toJourney(j, b.id), b.title, b.id == branch ? "tab on" : "tab")))
      ),
      h("p", {}, `${many(hops.length, "hop")}, read from the top down. Each row is one hop: what happens and why, with its arrow beside it. Open a hop for what is sent, what comes back, who may ask and the code.`),
      h("div", { class: "seq" }, s("svg", { class: "defs", width: 0, height: 0, "aria-hidden": "true" }, markers()), rows),
      h(
        "ul",
        { class: "legend" },
        ["routes", "calls", "reads", "writes"].map((type) => h("li", {}, s("svg", { viewBox: "0 0 40 10", width: 40, height: 10, "aria-hidden": "true" }, s("path", { class: `edge e-${type}`, d: "M2,5 L38,5" })), type)),
        h("li", {}, s("svg", { viewBox: "0 0 40 10", width: 40, height: 10, "aria-hidden": "true" }, s("path", { class: "edge e-subscribes", d: "M2,5 L38,5" })), "an event delivered through Pub/Sub"),
        h("li", {}, s("svg", { viewBox: "0 0 40 10", width: 40, height: 10, "aria-hidden": "true" }, s("path", { class: "edge e-external", d: "M2,5 L38,5" })), "to or from outside the network")
      ),
    ];
  };

  // One hop: what is sent, what comes back, who may ask, how it is delivered,
  // where it was read from and the code.
  const hopPage = (id, number, query) => {
    const j = J.find((x) => x.id == id);
    const branch = j && branchOf(j, query);
    const hops = j ? hopsOf(j, branch) : [];
    const hop = hops[number - 1];
    if (!hop) return missing(`The journey ${id} has no hop ${number}.`);
    const [from, to] = [byId.get(hop.from), byId.get(hop.to)];
    // The route a request from the person or an answer to them is of.
    const routed = hop.external == "person" ? (to ? hops[number] : hops.slice(0, number).findLast((x) => x.type == "routes")) : hop.type == "routes" ? hop : undefined;
    const route = routed?.type == "routes" ? D.contracts[routed.from].routes.find((r) => r.target == routed.to) : undefined;
    // The command a request is for, and the one whose answer goes back.
    const asked = route ? byId.get(routed.to) : to?.kind == "command" && hop.type != "subscribes" ? to : undefined;
    const answering = hop.external == "person" && !to ? asked : to && asked;
    const sends = !(hop.external == "person" && !to) && asked;
    const handler = hop.type == "subscribes" || (to?.kind == "command" && !hop.external) ? to : from?.kind == "command" ? from : undefined;
    const b = handler && D.contracts[handler.id].behaviour;
    const edge = hop.edge && D.edges.find((e) => e.id == hop.edge);
    const step = (n, text) => hops[n - 1] && h("p", {}, link(toJourney(j, branch, n), `${text} ${n}`), ": ", says(hops[n - 1]));
    return [
      h(
        "section",
        { class: "lede" },
        h("p", { class: "kind" }, `hop ${number} of ${hops.length} `, trace()),
        h("h1", {}, says(hop)),
        hop.condition && h("p", {}, h("em", {}, `When ${hop.condition}.`)),
        hop.why && h("p", { class: "big" }, prose(hop.why)),
        h("p", { class: "muted" }, "Scenario step ", `"${hop.step.label}"`)
      ),
      h(
        "div",
        { class: "cards" },
        card("Before and after", "authored", step(number - 1, "Before it, hop"), step(number + 1, "After it, hop"), h("p", {}, link(toJourney(j, branch), "The whole journey"))),
        card(
          "What is sent",
          "derived",
          sends && [h("p", {}, "A request for ", ref(asked.id), "."), inputOf(D.contracts[asked.id])],
          !sends && hop.actions && h("p", {}, hop.type == "subscribes" ? "The saved event " : "The event ", events(hop), ". What the store keeps of it is on ", ref((hop.type == "subscribes" ? from : to).id), "."),
          hop.type == "reads" && h("p", {}, "A read of what ", ref(to.id), " holds."),
          hop.type == "calls" && to.kind == "event-store" && h("p", {}, "A call to ", ref(to.id), ". The wiring does not say whether it reads or writes.")
        ),
        card("What comes back", "derived", answering && [h("p", {}, "The answer of ", ref(asked.id), "."), answersOf(D.contracts[asked.id])]),
        card(
          "Who may ask",
          "derived",
          route && table(["Gateway", "Route", "Protection", "Privileges", "Also"], [[ref(routed.from), ...routeRow(route)]]),
          !route && asked && h("p", {}, "Called from inside the network. ", D.components.some((g) => (D.contracts[g.id].routes || []).some((r) => r.target == asked.id)) ? "A gateway routes to it as well." : "No gateway routes to it."),
          !route && asked && D.contracts[asked.id].contexts && h("p", {}, "Needs in the token: ", D.contracts[asked.id].contexts.map((c, i) => [i ? ", " : "", h("code", {}, c)]))
        ),
        card(
          "Delivery",
          undefined,
          h("p", {}, hop.external ? "To or from outside the network." : hop.authored ? "Made in the code of the procedure it leaves from." : MODE[hop.mode], " ", badge(hop.external || hop.authored ? "authored" : "derived")),
          hop.inline && h("p", {}, "The command answers with ", h("code", {}, "afterCommit"), " for this event, so the request that saved it runs this work too, before it answers. ", badge("derived")),
          hop.waitsFor && h("p", {}, `What waits: ${WAIT[hop.waitsFor]}. `, badge("authored")),
          hop.condition && h("p", {}, `Happens when ${hop.condition}. `, badge("authored"))
        ),
        card(
          "Retries and failure",
          "authored",
          b && h("p", { class: "muted" }, "What ", h("code", {}, b.file), " says of ", ref(handler.id), ". Reviewed, not measured."),
          b && ["Timing", "Idempotency", "Concurrency", "Failure"].filter((part) => b.parts[part]).map((part) => h("details", {}, h("summary", {}, part == "Failure" ? "Errors and failure" : part), h("p", {}, prose(b.parts[part]))))
        ),
        card(
          "Evidence",
          edge ? "derived" : "authored",
          edge && [h("p", {}, "The edge ", h("code", {}, edge.id), ", read from:"), readFrom(edge)],
          hop.unread && h("p", {}, "The model reads no ", events({ actions: hop.unread }), " from this code: the action is worked out when it runs. The name fits the part of it that is written out and the store declares it. A person named it here, with the lines below as evidence. ", badge("authored")),
          hop.authored && h("p", {}, "The model has no edge for this hop: what it writes is worked out when the code runs. A person wrote the hop, with the lines below as its evidence. The store declares each event it names."),
          hop.external && h("p", {}, "One end is outside the network, so the model has no edge for it."),
          h("p", { class: "muted" }, "That this hop happens here, in this order, is ", h("code", {}, D.journeys.file), ".")
        ),
        card(
          "Code",
          "derived",
          hop.focus && h("p", {}, link(toCode(hop.focus.file, [...new Set(hop.focus.lines)].join("-")), `Open the code at ${hop.focus.lines[0] == hop.focus.lines[1] ? `line ${hop.focus.lines[0]}` : `lines ${hop.focus.lines.join(" to ")}`}`, "open"), " of ", h("code", {}, hop.focus.file)),
          h("ul", {}, [from, to].filter(Boolean).map((c) => h("li", {}, ref(c.id), c.sources.length ? "" : ": all framework, with no code of its own here")))
        )
      ),
    ];
  };

  const missing = (text) => [h("section", { class: "lede" }, h("h1", {}, "Nothing here"), h("p", {}, text), h("p", {}, link("#/start", "Back to the start")))];

  // Routing. Every state has an address.
  const setScope = (on) => {
    showAll = on;
    document.getElementById("scope").checked = on;
  };
  const crumb = (...parts) =>
    crumbs.replaceChildren(...parts.flatMap((p, i) => [i ? h("span", { "aria-hidden": "true" }, " › ") : "", p]));
  const render = () => {
    const [route, search = ""] = decodeURI(location.hash.replace(/^#\/?/, "")).split("?");
    const query = new URLSearchParams(search);
    const [head, ...rest] = route.split("/");
    const tail = rest.join("/");
    drawer.hidden = true;
    let nodes;
    if (head == "domain") {
      nodes = neighborhood(tail, query);
      crumb(link("#/start", "Network"), groups.get(tail)?.title || tail);
    } else if (head == "procedure") {
      const id = decodeURIComponent(tail);
      const c = byId.get(id);
      nodes = contract(id);
      crumb(link("#/start", "Network"), c ? link(toGroup(c.group), groups.get(c.group).title) : "", c ? `${KIND[c.kind]} ${c.name}` : id);
    } else if (head == "code") {
      const c = ownerOf.get(tail);
      nodes = code(tail, query);
      crumb(link("#/start", "Network"), c ? link(toGroup(c.group), groups.get(c.group).title) : "", c ? link(toProcedure(c.id), `${KIND[c.kind]} ${c.name}`) : "", "code");
    } else if (head == "journey") {
      const [id, , n] = rest;
      const j = J.find((x) => x.id == id);
      nodes = n ? hopPage(id, Number(n), query) : journey(id, query);
      const branch = j && branchOf(j, query);
      crumb(...[link("#/start", "Network"), n && j ? link(toJourney(j, branch), j.title) : j?.title || id, n && `hop ${n}`].filter(Boolean));
    } else if (head == "kind") {
      nodes = kindList(tail);
      crumb(link("#/start", "Network"), KIND[tail] || tail);
    } else if (head == "atlas") {
      nodes = atlas();
      crumb(link("#/start", "Network"), "The whole map");
    } else {
      nodes = start();
      crumb("Network");
    }
    const wrap = h("div", { class: `view v-${head || "start"}` }, nodes);
    view.replaceChildren(wrap);
    document.title = `${view.querySelector("h1")?.textContent || "Network"}, Blossm architecture`;
    const focus = view.querySelector(".gutter .focus");
    if (focus) focus.scrollIntoView({ block: "center" });
    else window.scrollTo(0, 0);
  };

  // Search: exact id, then a name that starts with it, then anywhere.
  const input = document.getElementById("search");
  const results = document.getElementById("results");
  const entries = [
    ...D.components.map((c) => ({ text: `${c.id} ${KIND[c.kind]} ${title(c)} ${c.dir}`, key: c.id, label: c.id, note: KIND[c.kind], href: toProcedure(c.id), scope: c.scope })),
    ...D.groups.map((g) => ({ text: g.title, key: g.title, label: g.title, note: "domain", href: toGroup(g.id), scope: g.scope })),
    ...J.map((j) => ({ text: `${j.title} ${j.id}`, key: j.title, label: j.title, note: "journey", href: toJourney(j), scope: "in" })),
    ...D.components.flatMap((c) => (D.contracts[c.id].actions || []).map((a) => ({ text: a, key: a, label: a, note: `event of ${c.id}`, href: toProcedure(c.id), scope: c.scope }))),
    ...D.components.flatMap((c) => (D.contracts[c.id].routes || []).map((r) => ({ text: r.name, key: r.name, label: r.name, note: `route of ${c.id}`, href: toProcedure(r.target || c.id), scope: c.scope }))),
    ...Object.keys(D.sources).map((file) => ({ text: file, key: file, label: file, note: "file", href: toCode(file), scope: "in" })),
  ].map((e) => ({ ...e, text: e.text.toLowerCase(), key: e.key.toLowerCase() }));
  const find = (q) => {
    const rank = (e) => (e.key == q ? 0 : e.key.startsWith(q) || e.text.split(/[ ./]/).some((w) => w.startsWith(q)) ? 1 : e.text.includes(q) ? 2 : 9);
    const found = entries
      .filter((e) => showAll || e.scope == "in")
      .map((e) => [rank(e), e])
      .filter(([r]) => r < 9)
      .sort((a, b) => a[0] - b[0] || a[1].label.localeCompare(b[1].label))
      .map(([, e]) => e)
      .slice(0, 20);
    // Then what the behaviour rows say, and the code itself.
    for (const c of D.components) {
      if (found.length >= 30) break;
      const parts = D.contracts[c.id].behaviour?.parts;
      if (parts && Object.values(parts).some((t) => t.toLowerCase().includes(q)) && !found.some((e) => e.href == toProcedure(c.id)))
        found.push({ label: c.id, note: "behaviour mentions it", href: toProcedure(c.id) });
    }
    for (const [file, source] of Object.entries(D.sources)) {
      if (found.length >= 40) break;
      const at = source.raw.toLowerCase().indexOf(q);
      if (at >= 0) found.push({ label: file, note: "code holds it", href: toCode(file, source.raw.slice(0, at).split("\n").length) });
    }
    return found;
  };
  const showResults = () => {
    const q = input.value.trim().toLowerCase();
    if (q.length < 2) return (results.hidden = true);
    const found = find(q);
    results.replaceChildren(...(found.length ? found.map((e) => h("li", {}, h("a", { href: e.href }, h("span", {}, e.label), h("small", {}, e.note)))) : [h("li", { class: "muted" }, "Nothing found")]));
    results.hidden = false;
  };
  input.addEventListener("input", showResults);
  input.addEventListener("focus", showResults);
  input.addEventListener("keydown", (event) => {
    if (event.key == "Enter") results.querySelector("a")?.click();
    if (event.key == "ArrowDown") results.querySelector("a")?.focus();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key == "/" && document.activeElement != input) {
      event.preventDefault();
      input.focus();
    }
    if (event.key == "Escape") {
      input.value = "";
      results.hidden = true;
      drawer.hidden = true;
      if (document.activeElement == input) input.blur();
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".search")) results.hidden = true;
  });
  document.getElementById("scope").addEventListener("change", (event) => {
    showAll = event.target.checked;
    render();
  });

  document.getElementById("foot").append(
    `Built from the checkout it was run in. Source fingerprint ${D.fingerprint.slice(0, 12)}, `,
    `@blossm/cli ${D.toolboxVersions["@blossm/cli"] ?? "unknown"}. `,
    "Derived is read from the source by the generator. Authored is prose a person wrote."
  );
  window.addEventListener("hashchange", () => {
    results.hidden = true;
    render();
    view.focus({ preventScroll: true });
  });
  render();
})();
