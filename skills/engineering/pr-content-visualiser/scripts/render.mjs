#!/usr/bin/env node
// Draws the page from facts.json and the agent's review.json as one
// self-contained HTML file. Its diagrams are plain HTML grids, with a small
// inlined script that draws their links, so it needs no network to read.
//
//   node render.mjs --facts facts.json --review review.json [--glossary CONTEXT.md] [--out page.html] [--checks checks.txt]
//
// Without --out it writes page.html beside review.json.
//
// Language problems (a marked word that isn't a glossary term, an avoided word)
// are printed to stderr and written beside the page as checks.txt; they never
// appear on the page.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
);
const facts = JSON.parse(readFileSync(args.facts, "utf8"));
const review = JSON.parse(readFileSync(args.review, "utf8"));
// A repository without a glossary still gets a page; every marked term is then a check.
const glossaryText = args.glossary && existsSync(args.glossary) ? readFileSync(args.glossary, "utf8") : "";
const checks = [];
args.out ||= join(dirname(resolve(args.review)), "page.html");

// ---------- glossary ----------

const glossary = {};
for (const m of glossaryText.matchAll(/^\*\*(.+?)\*\*:\n([\s\S]*?)(?=\n\*\*.+?\*\*:\n|\n#{1,6} |$(?![\s\S]))/gm)) {
  const body = m[2].replace(/\n_Avoid_:[\s\S]*$/, "").replace(/\s+/g, " ").trim();
  const first = body.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? body;
  glossary[m[1].toLowerCase()] = { term: m[1], definition: first };
  const avoid = m[2].match(/_Avoid_:\s*([\s\S]*?)(?:\n\n|$)/)?.[1].replace(/\s+/g, " ").replace(/\.$/, "");
  if (avoid) {
    const items = avoid.split(/,\s*/);
    if (items.every((w) => w.split(" ").length <= 3 && !/[()]/.test(w))) glossary[m[1].toLowerCase()].avoid = items.map((w) => w.toLowerCase());
  }
}
// "field evidence" finds FieldEvidence, and a plural finds its term.
const squashed = Object.fromEntries(Object.entries(glossary).map(([k, g]) => [k.replace(/[\s-]/g, ""), g]));
const lookup = (word) => { const w = word.toLowerCase(), s = w.replace(/[\s-]/g, ""); return glossary[w] ?? glossary[w.replace(/s$/, "")] ?? squashed[s] ?? squashed[s.replace(/s$/, "")]; };

// A term shows in sentence case: each word lower-case unless the glossary
// itself capitalises it mid-sentence (Outlook, Google), or it is an acronym or
// a code-style name (LLM, FieldEvidence).
const midSentence = { upper: {}, lower: {} };
for (const m of glossaryText.matchAll(/[a-z,;] ([A-Za-z][a-z]+)\b/g)) {
  const w = m[1], key = w.toLowerCase();
  (w[0] === w[0].toUpperCase() ? midSentence.upper : midSentence.lower)[key] = ((w[0] === w[0].toUpperCase() ? midSentence.upper : midSentence.lower)[key] || 0) + 1;
}
const keepsCapital = (w) => /^[A-Z]{2,}s?$/.test(w) || /[a-z][A-Z]/.test(w) || (midSentence.upper[w.toLowerCase()] || 0) > (midSentence.lower[w.toLowerCase()] || 0);
function sentenceCase(text, atStart) {
  const out = text.split(/(\s+|-)/).map((w) => (keepsCapital(w) ? w : w.toLowerCase())).join("");
  return atStart ? out.charAt(0).toUpperCase() + out.slice(1) : out;
}

// ---------- text ----------

const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const capital = (s) => String(s ?? "").replace(/^(\W*)(\p{Ll})/u, (_, lead, c) => lead + c.toUpperCase());
function termRef(raw, where, atStart = false) {
  const entry = lookup(raw);
  const shown = esc(sentenceCase(raw, atStart));
  if (!entry) { checks.push(`"${raw}" is marked but not a glossary term (${where})`); return shown; }
  return `<span class="t" tabindex="0" data-def="${esc(entry.term)}: ${esc(entry.definition)}">${shown}</span>`;
}
// An avoided word that is part of a glossary term's own name ("flight" in
// Flight record) is everyday vocabulary, not a stand-in for the term.
const termNames = Object.values(glossary).map((g) => g.term.toLowerCase());
const avoided = Object.values(glossary).flatMap((g) => (g.avoid || []).map((w) => [w, g.term]))
  .filter(([w]) => !termNames.some((t) => new RegExp(`\\b${w}\\b`).test(t)));
const flagged = new Set();
function prose(text, where = "text") {
  const plain = String(text ?? "").replace(/`[^`]*`/g, "").toLowerCase();
  for (const [w, term] of avoided) {
    if (flagged.has(`${w}|${where}`) || !new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(plain)) continue;
    flagged.add(`${w}|${where}`);
    checks.push(`"${w}" is an avoided word; the glossary says ${term} (${where})`);
  }
  return esc(capital(text))
    .replace(/\*\*(.+?)\*\*/g, (_, t, offset, whole) => termRef(t.replace(/&amp;/g, "&"), where, /^\s*$|[.!?:]\s+$/.test(whole.slice(0, offset))))
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}
const label = (s) => esc(s).replace(/`/g, "");
const SYM = { new: "+", changed: "~", removed: "−", same: "" };
const symTag = (state, note) => state === "same" ? `<span class="sym same">same</span>`
  : `<span class="sym ${state}">${SYM[state]} ${esc(note || { new: "new", changed: "changed", removed: "removed" }[state])}</span>`;
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ---------- areas ----------

// D9: areas are graded greys, from the user outwards; hue is kept for change
// state, which always carries a symbol and a word too. The agent names the
// areas for its change and picks each one's icon from a fixed set.
const ICONS = { phone: "📱", browser: "🖥️", desktop: "🪟", terminal: "⌨️", server: "⚙️", worker: "🔁", queue: "📬",
  database: "🗄️", files: "📁", library: "📦", build: "🛠️", ai: "🤖", outside: "🌐" };
const AREAS = review.areas.map((a) => ({ ...a, icon: ICONS[a.icon] ?? "▫️" }));
const area = (id) => AREAS.findIndex((a) => a.id === id);

// A part's lines come from facts.json, summed over the code files it names.
const fileLines = Object.fromEntries(facts.files.map((f) => [f.path, f]));
function partLines(p) {
  if (p.lines) return p.lines;
  const fs = (p.files || []).map((f) => fileLines[f] ?? facts.files.find((x) => x.path.endsWith("/" + f)));
  for (const [i, f] of fs.entries()) if (!f) checks.push(`part "${p.id}" names a file the diff doesn't touch: ${p.files[i]}`);
  const ok = fs.filter((f) => f && f.kind !== "test" && f.kind !== "fixture");
  return ok.length ? `+${ok.reduce((n, f) => n + f.added, 0)} −${ok.reduce((n, f) => n + f.deleted, 0)}` : "";
}

// ---------- grid diagrams ----------

// A part's column is how deep it sits in the calls: a part nothing calls is in
// the first column, and each other part sits right of its deepest caller.
function depths(map) {
  const depth = Object.fromEntries(map.parts.map((p) => [p.id, 0]));
  for (let round = 0; round < map.parts.length; round++)
    for (const l of map.links) if (l.from in depth && l.to in depth && depth[l.to] <= depth[l.from]) depth[l.to] = depth[l.from] + 1;
  return depth;
}
const WORD = { new: "new", changed: "changed", removed: "removed", same: "untouched" };
const SAYS = { new: "is new in this change.", changed: "is changed in this change.", removed: "is removed by this change.", same: "is untouched, but the change relies on it." };
function node(p) {
  const count = p.state === "same" ? "" : partLines(p);
  return `<button class="node ${p.state}" type="button" data-id="${p.id}" data-files="${esc((p.files || []).join("|"))}" data-says="${SAYS[p.state]}">`
    + `<span class="ntop"><span class="nsym">${SYM[p.state] || "·"}</span><span class="nword">${WORD[p.state]}</span>${count ? `<span class="ln">${count}</span>` : ""}</span>`
    + `<span class="nname">${label(p.label).replace(/(?<=[a-z])(?=[A-Z])/g, "<wbr>")}</span><span class="nvia"></span></button>`;
}
// One grey band per area, one column per call depth. The parts are buttons in
// plain HTML; graph.js draws the links once the browser has placed them, and a
// click on a part lists its files and links in the panel under the legend.
function graph(map) {
  const depth = depths(map), ids = new Set(map.parts.map((p) => p.id));
  const cols = [...new Set(Object.values(depth))].sort((a, b) => a - b);
  const bands = AREAS.map((a, i) => {
    const parts = map.parts.filter((p) => p.area === a.id);
    return parts.length ? `<div class="band a${i}"><div class="bname"><span>${a.icon}</span>${a.name}</div>${cols.map((c) => `<div class="cell">${parts.filter((p) => depth[p.id] === c).map(node).join("")}</div>`).join("")}</div>` : "";
  }).join("");
  for (const l of map.links) if (!ids.has(l.from) || !ids.has(l.to)) checks.push(`a link names an unknown part: ${l.from} → ${l.to}`);
  const links = map.links.filter((l) => ids.has(l.from) && ids.has(l.to)).map((l) => ({ from: l.from, to: l.to, state: l.state, label: (l.label || "").replace(/[`*]/g, "") }));
  const states = ["changed", "new", "removed", "same"].filter((s) => map.parts.some((p) => p.state === s));
  const wire = (s, text) => links.some((l) => l.state === s) ? `<span class="wkey"><svg width="34" height="10"><line x1="1" y1="5" x2="33" y2="5" class="w-${s}"/></svg>${text}</span>` : "";
  const legend = `<div class="legend">${states.map((s) => `<span class="mk ${s}">${SYM[s] || "·"} ${WORD[s]}</span>`).join("")}${wire("new", "new link")}${wire("same", "existing link")}${wire("removed", "removed link")}<span>Click a part to see its files and what it calls.</span></div>`;
  return `<div class="graph" style="--cols:${cols.length}" data-links="${esc(JSON.stringify(links))}"><svg class="wires" aria-hidden="true"></svg>${bands}</div>${legend}<div class="pinfo" hidden></div>`;
}

// ---------- sections ----------

// Every section is open: the page reads top to bottom with nothing to click.
function section(title, body, opts = {}) {
  const why = opts.because ? `<p class="because">${prose(opts.because, title)}</p>` : opts.q ? `<p class="q">${opts.q}</p>` : "";
  return `<section class="${opts.cls || ""}"><h2>${title}${opts.sum ? ` <span class="sum">${opts.sum}</span>` : ""}</h2>${why}${body}</section>`;
}
const kindLabel = (label, sub) => `<div class="kind"><span class="klabel">${label}</span><span class="sub">${sub}</span>`;
const out = [];
const v = review.visuals || {};

// Header
const chips = [
  `<b>+${facts.totals.added} / −${facts.totals.deleted}</b> · ${plural(facts.totals.fileCount, "file")}`,
  `${facts.totals.codeLines} lines of code`,
  facts.glossaryChanges.length ? `Glossary: <b>${plural(facts.glossaryChanges.length, "change")}</b>` : null,
].filter(Boolean).map((c) => `<span class="chip">${c}</span>`).join("");
// Drawn before the pull request exists (in an agent's sandbox), the page has no number yet.
const where = [facts.repository, facts.pullRequest && `#${facts.pullRequest}`].filter(Boolean).join(" ");
out.push(`<header><div class="top"><div class="kicker">${esc(where || "change")} · how it works</div><button class="theme" type="button" aria-label="Switch between light and dark">◐ <span>Theme</span></button></div>
<h1>${esc(review.title)}</h1><p class="lead">${prose(review.purpose, "purpose")}</p>
${review.biggerGoal ? `<p class="goal"><b>Part of a bigger goal:</b> ${prose(review.biggerGoal, "bigger goal")}</p>` : ""}
<div class="chips">${chips}</div></header>`);

// What you'll see differently
const facet = (f, side) => `<div class="side ${side}"><div class="head">${side === "before" ? "Before" : "After"}</div><p>${prose(f.caption, "outcome")}</p><ul>${f.items.map((i) => `<li>${prose(i, "outcome")}</li>`).join("")}</ul></div>`;
out.push(section("What you'll see differently", `<p class="example">${prose(review.outcome.example, "outcome")}</p><div class="sides">${facet(review.outcome.before, "before")}${facet(review.outcome.after, "after")}</div>`));

// Before/after screenshots (R25): the facts name the captured files, and the
// page carries them as data, so it still shows them opened from disk.
const image = (path, alt) => path ? `<img alt="${esc(alt)}" src="data:image/png;base64,${readFileSync(path).toString("base64")}">` : `<div class="noshot">No screen</div>`;
const shots = (facts.screenshots ?? []).filter((s) => s.before || s.after);
if (shots.length) out.push(section("Screenshots", shots.map((s) => `<h3>${esc(s.alt)}</h3>${s.shows ? `<p>${prose(s.shows, "screenshots")}</p>` : ""}<div class="sides shots"><div class="side before"><div class="head">Before</div>${image(s.before, `Before: ${s.alt}`)}</div><div class="side after"><div class="head">After</div>${image(s.after, `After: ${s.alt}`)}</div></div>`).join(""), { q: "Captured at the base commit and at the head." }));

// Change map: untouched parts the change leans on are drawn too, dashed and faded.
out.push(section("Change map", `${kindLabel("System parts", "what the change touches, grouped by where it runs and ordered by who calls whom")}${graph(review.changeMap)}</div>`));

// Check this
if (v.focus) out.push(section("Check this", `<p>${prose(v.focus.what, "focus")}</p><div class="small muted"><code>${esc(v.focus.file)}</code></div><div class="diff">${v.focus.removed.map((l) => `<div class="r">- ${esc(l)}</div>`).join("")}${v.focus.added.map((l) => `<div class="a">+ ${esc(l)}</div>`).join("")}</div>`, { because: v.focus.because, cls: "check" }));

// How we got here: a tree from what was wanted, each step under the one that
// made it necessary, so the reader sees why each part had to change.
const partLabel = Object.fromEntries(review.changeMap.parts.map((p) => [p.id, p]));
const ROLE = { main: "Main task", needed: "Needed for it", consistency: "To stay consistent", linking: "Ties it together", edge: "Came up along the way" };
const lower = (html) => html.replace(/^((?:<[^>]*>)*)([A-Z])(?=[a-z ])/, (_, tags, c) => tags + c.toLowerCase());
const chainSteps = review.trail.steps;
// The files a step changed, or every file behind its parts, by name; the folder is added only where two
// changed files share a name.
const baseName = (path) => path.split("/").pop();
const stepFiles = (step, n) => {
  const paths = (step.files || step.parts.flatMap((id) => partLabel[id]?.files || [])).map((f) => {
    const found = fileLines[f] ?? facts.files.find((x) => x.path.endsWith("/" + f));
    if (!found && step.files) checks.push(`trail step ${n} names a file the diff doesn't touch: ${f}`);
    return found?.path ?? f;
  });
  return [...new Set(paths)].map((path) => {
    const shared = facts.files.filter((x) => baseName(x.path) === baseName(path)).length > 1;
    return `<code title="${esc(path)}">${esc(shared ? path.split("/").slice(-2).join("/") : baseName(path))}</code>`;
  }).join("");
};
// Numbered in reading order, top to bottom, not in the order they were listed.
let shown = 0;
const branch = (from) => {
  const kids = chainSteps.map((s, i) => [s, i]).filter(([s]) => s.follows === from);
  return kids.length ? `<ul>${kids.map(([s, i]) => `<li><div class="link ${s.role}">
    <div class="ntop"><span class="n">${++shown}</span><span class="role">${ROLE[s.role]}</span></div>
    <div class="did">${prose(s.did, "trail")}</div><div class="why">Because ${lower(prose(s.because, "trail"))}</div>
    <div class="parts">${s.parts.map((id) => { const p = partLabel[id]; return p ? `<span class="part ${p.state}">${SYM[p.state]} ${label(p.label)}</span>` : (checks.push(`trail step ${i + 1} names unknown part "${id}"`), ""); }).join("")}</div>
    <div class="files">${stepFiles(s, i + 1)}</div>
  </div>${branch(i + 1)}</li>`).join("")}</ul>` : "";
};
out.push(section("How we got here", `<div class="chain"><div class="wanted"><span class="role">You wanted</span>${prose(review.trail.wanted, "trail")}</div>${branch(0)}</div>`,
  { q: "What was needed, what we did for it, and what each step then made necessary.", sum: plural(chainSteps.length, "step") }));

// The agent's chosen visuals, in the template's order
if (v.journey) out.push(section("The user's journey", `${kindLabel("User journey", "what a person does, screen by screen")}<div class="screens"><span class="person">🧍</span>${v.journey.steps.map((s, i) => `<span class="arrow">→</span><div class="screen ${s.state}"><span class="n">${i + 1}</span>${s.shows.map((b) => `<div class="b">${esc(b)}</div>`).join("")}<div class="cap">${esc(s.does)}${s.state !== "same" ? ` <span class="${s.state}">(${SYM[s.state]})</span>` : ""}</div><div class="scr">${esc(s.screen)}</div></div>`).join("")}</div></div>`, { because: v.journey.because }));
if (v.inputToRecord) {
  const fixed = v.inputToRecord.rows.filter((r) => r.fixed).length;
  out.push(section("What gets saved", `<p class="small muted">${prose(capital(v.inputToRecord.input), "what gets saved")}</p><table><tr><th>From the input</th><th>Field</th><th>Before</th><th>After</th></tr>${v.inputToRecord.rows.map((r) => `<tr><td><code>${esc(r.from)}</code></td><td>${prose(r.field, "what gets saved")}</td><td class="${r.fixed ? "was" : ""}">${esc(r.before)}</td><td class="${r.fixed ? "now" : ""}">${esc(r.after)}</td></tr>`).join("")}</table>`, { because: v.inputToRecord.because, sum: `${plural(v.inputToRecord.rows.length, "field")}${fixed ? ` · ${fixed} fixed` : ""}` }));
}
if (v.stepsByArea) {
  // One lane per area the flow crosses, one column per step, so the eye follows
  // the hops. The example, when there is one, walks the same numbered steps.
  const steps = v.stepsByArea.steps, used = AREAS.filter((a) => steps.some((s) => s.area === a.id));
  const lanes = used.map((a) => `<div class="lane a${area(a.id)}"><div class="bname"><span>${a.icon}</span>${esc(a.name)}</div>${steps.map((s, i) => `<div class="cell">${s.area === a.id
    ? `<div class="lstep ${s.state}"><span class="ntop"><span class="n">${i + 1}</span>${s.state === "same" ? "" : symTag(s.state, s.note)}</span><span class="ltext">${prose(s.text, "steps by area")}</span></div>` : ""}</div>`).join("")}</div>`).join("");
  const ex = v.stepsByArea.example;
  const example = ex ? `<div class="example-run"><div class="head">For example: ${prose(ex.input, "steps by area")}</div><ol>${ex.steps.map((t) => `<li>${prose(t, "steps by area")}</li>`).join("")}</ol></div>` : "";
  out.push(section("Where each step runs", `<div class="lanes" style="--steps:${steps.length}">${lanes}</div>${example}`, { because: v.stepsByArea.because }));
}
if (v.shapeBeforeAfter) out.push(section("The shape before and after", `<div class="shapecap">Before</div>${graph(v.shapeBeforeAfter.before)}<div class="shapecap">After</div>${graph(v.shapeBeforeAfter.after)}`, { because: v.shapeBeforeAfter.because }));
if (v.layers) out.push(section("How deep it goes", v.layers.layers.map((l) => `<div class="layer ${l.touched ? "hit" : ""}"><span>${esc(l.label)}${l.code ? ` <code>${esc(l.code)}</code>` : ""}</span><span class="w">${l.touched ? esc(l.note || "changed") : "untouched"}</span></div>`).join(""), { because: v.layers.because }));
if (v.states) {
  // One row per move; the When column shows only when the agent said when.
  const when = v.states.moves.some((m) => m.when), named = v.states.states.filter((s) => s.state !== "same");
  const rows = v.states.moves.map((m) => `<tr class="move ${m.state}"><td>${esc(m.from)}</td>${when ? `<td>${esc(m.when || "")}</td>` : ""}<td>${esc(m.to)}</td><td>${symTag(m.state)}</td></tr>`).join("");
  out.push(section(`States of ${esc(v.states.of)}`, `${named.length ? `<p class="small">${named.map((s) => `${symTag(s.state)} ${esc(s.id)}`).join(" · ")}</p>` : ""}<table class="states"><tr><th>From</th>${when ? "<th>When</th>" : ""}<th>To</th><th class="w110">This change</th></tr>${rows}</table>`, { because: v.states.because }));
}
if (v.cost) out.push(section("New running costs", `<table><tr><th>What</th><th>Before</th><th>After</th></tr>${v.cost.items.map((c) => `<tr><td>${esc(capital(c.what))}</td><td>${esc(c.before)}</td><td>${esc(c.after)}</td></tr>`).join("")}</table>`, { because: v.cost.because }));

// What the facts show from the diff
function wordDiff(a, b) {
  const A = a.split(/(\s+)/), B = b.split(/(\s+)/), n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, html = "";
  while (i < n && j < m) {
    if (A[i] === B[j]) { html += esc(A[i]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) html += `<del>${esc(A[i++])}</del>`;
    else html += `<ins>${esc(B[j++])}</ins>`;
  }
  while (i < n) html += `<del>${esc(A[i++])}</del>`;
  while (j < m) html += `<ins>${esc(B[j++])}</ins>`;
  return html;
}
const flat = (s) => (s || "").replace(/\n_Avoid_:[\s\S]*$/, "").replace(/\s+/g, " ").trim();
if (facts.glossaryChanges.length) out.push(section("Glossary changes", `<table>${facts.glossaryChanges.map((g) => `<tr><td class="w110">${symTag({ added: "new", redefined: "changed", removed: "removed" }[g.change], g.change)}</td><td><b>${esc(g.term)}</b>: ${g.change === "redefined" ? wordDiff(flat(g.before), flat(g.after)) : g.change === "added" ? `<ins>${esc(flat(g.after))}</ins>` : `<del>${esc(flat(g.before))}</del>`}</td></tr>`).join("")}</table>`, { q: `From <code>${esc(facts.glossaryPath)}</code>, as the diff changes it.` }));
if (facts.schemaFiles.length) {
  // The facts know a schema file changed; the agent says what that means for the records.
  const sd = review.storedData;
  if (!sd) checks.push("a schema file changed but review.json has no storedData");
  const rows = sd ? `<table><tr><th></th><th>Field</th><th>What it holds</th><th>Records saved before</th></tr>${sd.fields.map((f) => `<tr><td>${symTag(f.state)}</td><td><code>${esc(f.record)}.${esc(f.field)}</code></td><td>${prose(f.holds, "stored data")}</td><td>${prose(f.existing, "stored data")}</td></tr>`).join("")}</table>` : "";
  out.push(section("Stored data shape", `${sd ? `<p>${prose(sd.summary, "stored data")}</p>` : ""}${rows}<p class="small muted">From ${facts.schemaFiles.map((f) => `<code>${esc(f)}</code>`).join(", ")}.</p>`));
}
if (facts.packages.length || facts.configFiles.length) out.push(section("Config, secrets and packages", `<ul>${facts.packages.map((p) => `<li>${p.before ? (p.after ? "~" : "−") : "+"} <code>${esc(p.name)}</code> ${esc(p.before || "")}${p.before && p.after ? " → " : ""}${esc(p.after || "")} · <code>${esc(p.manifest)}</code></li>`).join("")}${facts.configFiles.map((f) => `<li>~ <code>${esc(f)}</code></li>`).join("")}</ul>`));
// New names by family
if (review.newNames.length) {
  const fams = {};
  for (const n of review.newNames) (fams[n.family ?? ""] ||= []).push(n);
  const items = Object.entries(fams).map(([fam, names]) => `<li>${fam ? termRef(fam, "new names", true) : `<span class="muted">No glossary term yet</span>`}<ul>${names.map((n) => `<li><code>${esc(n.name)}</code> <span class="tag new">+ new</span><span class="what">${prose(n.meaning, "new names")}</span></li>`).join("")}</ul></li>`).join("");
  out.push(section("New names", `<div class="tree"><ul>${items}</ul></div>`, { q: "Each new name sits under the glossary term it belongs to.", sum: plural(review.newNames.length, "name") }));
}

// Treemap of lines changed
function squarify(items, x, y, w, h) {
  const total = items.reduce((n, i) => n + i.value, 0), rects = [];
  let rest = items.slice().sort((a, b) => b.value - a.value), size = w * h;
  const scale = (val) => (val / total) * size;
  while (rest.length) {
    const vertical = w >= h, side = vertical ? h : w;
    let row = [rest[0]];
    const worst = (r) => { const s = r.reduce((n, i) => n + scale(i.value), 0); return Math.max(...r.map((i) => Math.max((side * side * scale(i.value)) / (s * s), (s * s) / (side * side * scale(i.value))))); };
    let best = worst(row);
    while (row.length < rest.length) { const next = worst([...row, rest[row.length]]); if (next > best) break; row.push(rest[row.length]); best = next; }
    const s = row.reduce((n, i) => n + scale(i.value), 0), thick = s / side;
    let off = 0;
    for (const i of row) { const len = scale(i.value) / thick; rects.push(vertical ? { ...i, x, y: y + off, w: thick, h: len } : { ...i, x: x + off, y, w: len, h: thick }); off += len; }
    if (vertical) { x += thick; w -= thick; } else { y += thick; h -= thick; }
    rest = rest.slice(row.length);
  }
  return rects;
}
const groups = {};
for (const f of facts.files) {
  const k = f.kind === "code" ? "code" : f.kind === "doc" ? "docs" : "tests";
  const name = f.module === "CONTEXT" ? "glossary" : f.module;
  (groups[`${name}|${k}`] ||= { name, k, value: 0 }).value += f.added + f.deleted;
}
const tiles = squarify(Object.values(groups).filter((g) => g.value), 0, 0, 100, 100).map((r) =>
  `<div class="tile ${r.k}" style="left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%" title="${esc(r.name)} ${r.k} · ${r.value}"><b>${esc(r.name)}</b> ${r.k} · ${r.value}</div>`).join("");
const modules = new Set(facts.files.map((f) => f.module)).size;
out.push(section("Where the lines went", `<div class="treemap">${tiles}</div><div class="legend"><span class="mk tile-key code">code</span><span class="mk tile-key tests">tests and test data</span><span class="mk tile-key docs">docs</span><span>size = lines added and removed</span></div>`, { sum: `${plural(facts.totals.fileCount, "file")} in ${plural(modules, "module")}` }));

// The agent's skipped visuals stay in review.json for checking the agent;
// they are not part of reviewing the change.
for (const s of review.skipped) checks.push(`skipped ${s.visual}: ${String(s.why ?? "").replace(/\*\*(.+?)\*\*/g, "$1")}`);

out.push(`<footer>Base <code>${facts.base.slice(0, 7)}</code> · head <code>${facts.head.slice(0, 7)}</code>${facts.uncommitted ? " with uncommitted changes" : ""} · drawn by pr-content-visualiser</footer>`);

// ---------- page ----------

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..");
const css = readFileSync(join(SKILL, "template", "page.css"), "utf8");
const js = readFileSync(join(SKILL, "template", "graph.js"), "utf8");
const theme = readFileSync(join(SKILL, "template", "theme.js"), "utf8");
writeFileSync(args.out, `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark"><title>${esc(review.title)}</title><script>${theme}</script><style>${css}</style></head>
<body><main>${out.join("\n")}</main><script>${js}</script></body></html>\n`);
writeFileSync(args.checks || join(dirname(resolve(args.out)), "checks.txt"), checks.length ? checks.join("\n") + "\n" : "no problems\n");
for (const c of checks.filter((c) => !c.startsWith("skipped "))) console.error("check:", c);
console.error(`wrote ${args.out}`);
