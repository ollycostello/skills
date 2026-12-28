// Draws each grid diagram's links once the browser has laid out its parts, and again on resize.
// The page reads without this: parts, areas and states are plain HTML.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const name = (graph, id) => graph.querySelector(`.node[data-id="${id}"] .nname`)?.textContent ?? id;
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function draw(graph) {
    const svg = graph.querySelector("svg.wires");
    svg.innerHTML = "";
    const box = graph.getBoundingClientRect();
    const rect = (id) => {
      const r = graph.querySelector(`.node[data-id="${id}"]`).getBoundingClientRect();
      const l = r.left - box.left + graph.scrollLeft, t = r.top - box.top;
      return { l, r: l + r.width, t, b: t + r.height, cy: t + r.height / 2 };
    };
    svg.setAttribute("viewBox", `0 0 ${graph.scrollWidth} ${graph.clientHeight}`);
    svg.style.width = graph.scrollWidth + "px";
    // Spread each part's links along its edge, in the order of the parts at the other end.
    const ends = {};
    const slot = (out, id, other) => {
      const list = (ends[out + id] ??= graph._links.filter((l) => (out ? l.from : l.to) === id)
        .map((l) => (out ? l.to : l.from)).sort((x, y) => rect(x).cy - rect(y).cy));
      return [list.indexOf(other), list.length];
    };
    const at = (r, [i, n]) => r.t + ((r.b - r.t) * (i + 1)) / (n + 1);
    const nodes = [...graph.querySelectorAll(".node")].map((p) => rect(p.dataset.id));
    for (const { from, to, state } of graph._links) {
      const a = rect(from), b = rect(to);
      const y1 = at(a, slot(true, from, to)), y2 = at(b, slot(false, to, from));
      const x1 = a.r, x2 = b.l - 6, k = Math.max(30, (x2 - x1) / 2);
      // A link that would cross another part goes around beneath the parts it passes.
      const between = nodes.filter((r) => r.l > x1 && r.r < x2 && r.b > Math.min(y1, y2) - 4 && r.t < Math.max(y1, y2) + 4);
      const yb = between.length ? Math.max(...between.map((r) => r.b), y1, y2) + 14 : null;
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", yb === null ? `M${x1},${y1} C${x1 + k},${y1} ${x2 - k},${y2} ${x2},${y2}`
        : `M${x1},${y1} C${x1 + 24},${y1} ${x1 + 4},${yb} ${x1 + 30},${yb} L${x2 - 30},${yb} C${x2 - 4},${yb} ${x2 - 24},${y2} ${x2},${y2}`);
      path.setAttribute("class", `w-${state}`);
      path.setAttribute("marker-end", `url(#arrow-${state})`);
      path.dataset.ends = `${from} ${to}`;
      svg.append(path);
    }
    const marker = (state, size, color) => `<marker id="arrow-${state}" viewBox="0 0 10 10" refX="8" refY="5" markerUnits="userSpaceOnUse" markerWidth="${size}" markerHeight="${size}" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(${color})"/></marker>`;
    svg.insertAdjacentHTML("afterbegin", `<defs>${marker("new", 10, "--new")}${marker("same", 8, "--still")}${marker("removed", 8, "--gone")}</defs>`);
  }
  function select(graph, id) {
    graph._sel = id;
    graph.querySelectorAll(".node").forEach((p) => p.classList.toggle("on", p.dataset.id === id));
    graph.classList.toggle("focus", !!id);
    graph.querySelectorAll("[data-ends]").forEach((el) => el.classList.toggle("lit", !!id && el.dataset.ends.split(" ").includes(id)));
    const info = graph.nextElementSibling?.nextElementSibling;
    if (!info?.classList.contains("pinfo")) return;
    if (!id) { info.hidden = true; return; }
    const part = graph.querySelector(`.node[data-id="${id}"]`);
    const files = part.dataset.files ? part.dataset.files.split("|") : [];
    const out = graph._links.filter((l) => l.from === id), inn = graph._links.filter((l) => l.to === id);
    const mark = { new: ` <span class="sym new">+ new link</span>`, removed: ` <span class="sym removed">− removed link</span>` };
    const say = (l, other) => `<li><b>${esc(name(graph, other))}</b>${l.label ? `: ${esc(l.label)}` : ""}${mark[l.state] ?? ""}</li>`;
    const list = (head, items) => items.length ? `<div class="small muted">${head}</div><ul>${items.join("")}</ul>` : "";
    info.innerHTML = `<p><b>${esc(name(graph, id))}</b> ${esc(part.dataset.says)}</p>`
      + list("Files", files.map((f) => `<li><code>${esc(f)}</code></li>`))
      + list("It calls", out.map((l) => say(l, l.to)))
      + list("It's called by", inn.map((l) => say(l, l.from)));
    info.hidden = false;
  }
  const graphs = [...document.querySelectorAll(".graph")];
  for (const g of graphs) {
    g._links = JSON.parse(g.dataset.links);
    g.addEventListener("click", (e) => {
      const p = e.target.closest(".node");
      select(g, p && !p.classList.contains("on") ? p.dataset.id : null);
    });
    // A new link says what it carries inside the part it reaches, so no label sits on a line.
    for (const { from, to, state, label } of g._links) {
      if (state !== "new" || !label) continue;
      g.querySelector(`.node[data-id="${to}"] .nvia`)?.insertAdjacentHTML("beforeend", `<span>+ from ${esc(name(g, from))}: ${esc(label)}</span>`);
    }
  }
  // Drawing again (after fonts load or a resize) keeps whatever part is picked.
  const all = () => graphs.forEach((g) => { draw(g); if (g._sel) select(g, g._sel); });
  all();
  const pick = location.hash.match(/select=(\w+)/)?.[1];
  if (pick && graphs[0]?.querySelector(`.node[data-id="${pick}"]`)) select(graphs[0], pick);
  addEventListener("resize", all);
  document.fonts?.ready.then(all);
})();
