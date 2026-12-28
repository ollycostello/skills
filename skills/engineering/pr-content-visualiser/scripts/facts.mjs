#!/usr/bin/env node
// Works out everything about a change that can be read from the diff, so the
// agent's review.json never has to state it.
//
//   node facts.mjs --repo <checkout> [--base <sha>] [--head <sha or tree>] [--pr n]
//     [--screenshots shots.json] [--repository owner/name] [--glossary CONTEXT.md]
//     [--architecture docs/architecture.md] [--ignore folder/] [--out facts.json]
//
// Without --head it reads the working tree, committed or not, and writes
// nothing into .git, so it runs inside a sandbox that may only write the
// checkout. Without --base it compares against the default branch.
// With --pr and no --base or --head it asks `gh` for the pull request's
// commits and fetches them, so that form needs the network.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((pairs, arg, i, all) => (arg.startsWith("--") ? [...pairs, [arg.slice(2), all[i + 1]]] : pairs), []),
);
// GIT_OPTIONAL_LOCKS=0 stops git refreshing the index as it reads.
const env = { ...process.env, GIT_OPTIONAL_LOCKS: "0" };
const git = (...a) => execFileSync("git", ["-C", args.repo, ...a], { encoding: "utf8", env, maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });
// A pull request names its own base and head.
if (args.pr && !args.base && !args.head) {
  const pr = JSON.parse(execFileSync("gh", ["pr", "view", args.pr, "--json", "baseRefOid,headRefOid,url"], { cwd: args.repo, encoding: "utf8" }));
  try { git("cat-file", "-e", pr.headRefOid); } catch { execFileSync("git", ["-C", args.repo, "fetch", "-q", "origin", `pull/${args.pr}/head`, pr.baseRefOid], { stdio: "ignore" }); }
  args.base = pr.baseRefOid; args.head = pr.headRefOid;
  args.repository ||= pr.url.match(/github\.com\/([^/]+\/[^/]+)\//)?.[1];
}
// No base given: the default branch, as the remote names it, else main or master.
if (!args.base) {
  for (const ref of ["origin/HEAD", "origin/main", "main", "origin/master", "master"]) {
    try { git("rev-parse", "--verify", "-q", ref); args.base = ref; break; } catch {}
  }
  if (!args.base) throw new Error("no --base given and no default branch found");
}
const worktree = !args.head;
const show = (rev, path) => {
  if (rev === null) return existsSync(join(args.repo, path)) ? readFileSync(join(args.repo, path), "utf8") : null;
  try { return git("show", `${rev}:${path}`); } catch { return null; }
};
// The head may be a tree rather than a commit, and a tree has no merge base.
const base = (() => { try { return git("merge-base", args.base, args.head ?? "HEAD").trim(); } catch { return args.base; } })();
// `null` is the working tree.
const head = worktree ? null : args.head;

// Files and lines
function kind(path) {
  if (/(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|Cargo\.lock)$/.test(path)) return "lock";
  if (/\.(test|spec)\.[jt]sx?$|(^|\/)(__tests__|e2e)\//.test(path)) return "test";
  if (/(^|\/)(testing|fixtures?)\//.test(path)) return "fixture";
  if (/\.md$/.test(path)) return "doc";
  return "code";
}
function module(path) {
  const src = path.match(/src\/([^/]+)\//);
  if (src) return src[1];
  if (!path.includes("/")) return path.replace(/\.md$/, "");
  return path.split("/").slice(0, 2).join("/");
}
// The working tree's untracked files count as added, all but the folder the
// page is being made in and one named by --ignore.
if (args.out) mkdirSync(dirname(resolve(args.out)), { recursive: true });
const own = args.out ? relative(realpathSync(args.repo), realpathSync(dirname(resolve(args.out)))).split(sep).join("/") : "";
const IGNORED = [...(own && !own.startsWith("..") ? [`${own}/`] : []), ...(args.ignore ? [args.ignore] : [])];
// An untracked link to a folder, such as a shared node_modules, has no lines.
const linksFolder = (path) => statSync(join(args.repo, path), { throwIfNoEntry: false })?.isDirectory() ?? true;
const untracked = worktree
  ? git("ls-files", "--others", "--exclude-standard").trim().split("\n").filter((p) => p && !IGNORED.some((dir) => p.startsWith(dir)) && !linksFolder(p))
    .map((path) => `${(show(null, path) ?? "").split("\n").filter((_, i, all) => i < all.length - 1 || all[i]).length}\t0\t${path}`)
  : [];
const numstat = [...git("diff", "--numstat", base, ...(worktree ? [] : [head])).trim().split("\n").filter(Boolean), ...untracked];
const files = numstat.map((line) => {
  const [added, deleted, path] = line.split("\t");
  return { path, added: Number(added) || 0, deleted: Number(deleted) || 0, kind: kind(path), module: module(path) };
});
const sum = (list) => list.reduce((n, f) => n + f.added + f.deleted, 0);
const codeLines = sum(files.filter((f) => f.kind === "code"));

const glossaryPath = args.glossary || "CONTEXT.md";
// A document whose Mermaid diagrams show the architecture, when one is named.
const architecturePath = args.architecture;

// Glossary: **Term**: blocks, compared at base and head
function terms(text) {
  const out = {};
  if (!text) return out;
  const re = /^\*\*(.+?)\*\*:\n([\s\S]*?)(?=\n\*\*.+?\*\*:\n|\n#{1,6} |$(?![\s\S]))/gm;
  for (const m of text.matchAll(re)) out[m[1]] = m[2].trim();
  return out;
}
const before = terms(show(base, glossaryPath)), after = terms(show(head, glossaryPath));
const glossaryChanges = [
  ...Object.keys(after).filter((t) => !(t in before)).map((term) => ({ term, change: "added", after: after[term] })),
  ...Object.keys(after).filter((t) => t in before && before[t] !== after[t]).map((term) => ({ term, change: "redefined", before: before[term], after: after[term] })),
  ...Object.keys(before).filter((t) => !(t in after)).map((term) => ({ term, change: "removed", before: before[term] })),
];

// Stored data shape, config and packages, architecture
const schemaFiles = files.filter((f) => /(^|\/)(storage\/)?schema\.ts$|migrations?\//.test(f.path)).map((f) => f.path);
const deps = (text) => { try { const j = JSON.parse(text); return { ...j.dependencies, ...j.devDependencies }; } catch { return {}; } };
const packages = files.filter((f) => f.path.endsWith("package.json")).flatMap((f) => {
  const a = deps(show(base, f.path)), b = deps(show(head, f.path));
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((n) => a[n] !== b[n])
    .map((name) => ({ manifest: f.path, name, before: a[name] ?? null, after: b[name] ?? null }));
});
const configFiles = files.filter((f) => /(^|\/)\.env(\.|$)|(^|\/)infra\//.test(f.path)).map((f) => f.path);
const mermaidBlocks = (text) => (text || "").match(/```mermaid[\s\S]*?```/g) || [];
const architectureChanged = !!architecturePath &&
  JSON.stringify(mermaidBlocks(show(base, architecturePath))) !== JSON.stringify(mermaidBlocks(show(head, architecturePath)));

const facts = {
  repository: args.repository || null,
  pullRequest: args.pr ? Number(args.pr) : null,
  base, head: worktree ? git("rev-parse", "HEAD").trim() : head,
  uncommitted: worktree,
  files,
  totals: { added: files.reduce((n, f) => n + f.added, 0), deleted: files.reduce((n, f) => n + f.deleted, 0), codeLines, fileCount: files.length },
  // R1: the agent's new names and security impact can also make a page full
  fullPage: codeLines >= 400 || schemaFiles.length > 0 || architectureChanged || glossaryChanges.length > 0,
  glossaryPath, glossaryChanges,
  schemaFiles, packages, configFiles,
  architectureChanged,
  // [{alt, shows, before, after}], image paths captured at the base and the head.
  screenshots: args.screenshots ? JSON.parse(readFileSync(args.screenshots, "utf8")) : [],
};
const out = JSON.stringify(facts, null, 2) + "\n";
if (args.out) writeFileSync(args.out, out); else process.stdout.write(out);
