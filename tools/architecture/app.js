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
      Object.keys(EDGE).concat("link").map((type) =>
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

  // Atlas: the whole network, one blossom to a domain.
  const flower = (group, [x, y], count) =>
    s(
      "a",
      { href: toGroup(group.id), class: `flower f-${group.id.split("/")[0]} ${group.scope == "out" ? "out" : ""}`, "aria-label": `${group.title}, ${count} procedures` },
      s(
        "g",
        { transform: `translate(${x},${y - 14})` },
        [0, 72, 144, 216, 288].map((turn) =>
          s("ellipse", { class: "petal", cx: 0, cy: -34, rx: 24, ry: 34, transform: `rotate(${turn})` })
        ),
        s("circle", { class: "centre", r: 19 }),
        s("text", { class: "count", y: 5 }, count),
        s("text", { class: "name", y: 92 }, group.title)
      )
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
          `${total} procedures in ${Object.keys(layout.nodes).length} domains. Each blossom is a domain, and the number at its centre is how many procedures it holds. A line is every call, read, write and delivered event between two domains. Open a blossom to see inside it.`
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
        Object.entries(layout.nodes).map(([id, at]) => flower(groups.get(id), at, counts.get(id)))
      ),
    ];
  };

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
      h(
        "ul",
        {},
        edge.evidence.map((e) =>
          h("li", {}, D.sources[e.file] ? link(toCode(e.file), e.file, "code") : h("code", {}, e.file), h("br"), h("span", { class: "muted" }, e.selector))
        )
      )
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
        s("rect", { x: x - 100, y: y - 23, width: 200, height: 46, rx: 23 }),
        s("circle", { class: "dot", cx: x - 80, cy: y, r: 6 }),
        s("text", { class: "name", x: x - 66, y: y - 2 }, c.kind.endsWith("gateway") ? KIND[c.kind] : c.name),
        s("text", { class: "tag", x: x - 66, y: y + 13 }, c.group != id ? `${KIND[c.kind]} in ${groups.get(c.group).title}` : D.contracts[c.id].routes ? `${D.contracts[c.id].routes.length} routes` : KIND[c.kind])
      );
    return [
      h(
        "section",
        { class: "lede" },
        h("h1", {}, group.title),
        h(
          "p",
          {},
          `${D.components.filter((c) => c.group == id).length} procedures, with the procedures of other domains they touch drawn faint. Open a procedure for its contract, or a line for where it was read from.`
        ),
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
    const routeRow = (r) => [
      h("code", {}, r.name),
      r.protection,
      r.privileges ? [].concat(r.privileges).join(", ") : "",
      [r.context, r.subject && `subject ${r.subject}`, r.key && `token signed with the ${r.key} key`, r.root === true && "needs a root", r.root === false && "takes no root", r.vouched === true && "vouched", r.vouched === false && "not vouched", r.basic && "takes Basic credentials", r.passedTo && `passed to ${r.passedTo}`, r.local && "served by the gateway itself"].filter(Boolean).join(", "),
    ];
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
        h("p", { class: "muted" }, h("code", {}, c.id), " in ", h("code", {}, c.dir))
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
          k.root === true && h("p", {}, "Needs a ", h("code", {}, "root"), ": the one thing it acts on."),
          k.root === false && h("p", {}, "Takes no ", h("code", {}, "root"), "."),
          k.contexts && h("p", {}, "Needs in the token: ", k.contexts.map((x, i) => [i ? ", " : "", h("code", {}, x)])),
          k.payload && table(["Field", "Type", "Optional"], Object.entries(k.payload).map(([name, f]) => [h("code", {}, name), typeof f == "object" && f ? String(f.type ?? "object") : String(f), typeof f == "object" && f && f.optional ? "yes" : "no"]))
        ),
        card(
          "Events",
          "derived",
          k.actions && h("p", {}, "Holds: ", k.actions.map((a, i) => [i ? ", " : "", h("code", {}, a)])),
          k.emits && k.emits.length > 0 && h("ul", {}, k.emits.map((e) => h("li", {}, "writes ", h("code", {}, e.action), " to ", ref(e.store)))),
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
          b && h("dl", {}, BEHAVIOUR.filter((part) => b.parts[part]).map((part) => [h("dt", {}, part == "Failure" ? "Errors and failure" : part), h("dd", {}, prose(b.parts[part]))])),
          b && b.risks.map((r) => h("details", {}, h("summary", {}, `Risk: ${r.section}`), h("p", { class: "muted" }, h("code", {}, r.file)), h("div", { class: "risk" }, r.text.split(/\n\s*\n/).map((p) => h("p", {}, prose(p))))))
        ),
        card(
          "Answers seen in tests",
          "derived",
          k.responseShapes && h("p", { class: "muted" }, "Field names and types of the answers the build's tests expect, with the values left out. Examples, not every answer there can be."),
          k.responseShapes && k.responseShapes.map(shape)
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
    const focus = Number(query.get("line"));
    const pre = h("pre", { class: `source language-${source.language}`, tabindex: 0 });
    // Made by the generator from the file, and checked to read back as it.
    pre.innerHTML = source.html;
    const gutter = h(
      "ol",
      { class: "gutter", "aria-hidden": "true" },
      Array.from({ length: lines }, (_, i) => h("li", { id: `L${i + 1}`, class: i + 1 == focus ? "focus" : "" }, link(toCode(file, i + 1), i + 1)))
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

  const missing = (text) => [h("section", { class: "lede" }, h("h1", {}, "Nothing here"), h("p", {}, text), h("p", {}, link("#/atlas", "Back to the whole network")))];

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
      crumb(link("#/atlas", "Network"), groups.get(tail)?.title || tail);
    } else if (head == "procedure") {
      const id = decodeURIComponent(tail);
      const c = byId.get(id);
      nodes = contract(id);
      crumb(link("#/atlas", "Network"), c ? link(toGroup(c.group), groups.get(c.group).title) : "", c ? `${KIND[c.kind]} ${c.name}` : id);
    } else if (head == "code") {
      const c = ownerOf.get(tail);
      nodes = code(tail, query);
      crumb(link("#/atlas", "Network"), c ? link(toGroup(c.group), groups.get(c.group).title) : "", c ? link(toProcedure(c.id), `${KIND[c.kind]} ${c.name}`) : "", "code");
    } else {
      nodes = atlas();
      crumb("Network");
    }
    const wrap = h("div", { class: `view v-${head || "atlas"}` }, nodes);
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
