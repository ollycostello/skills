// The skill's scripts on their own: run with `npm test` from the repository root.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validate } from "../scripts/validate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const scripts = join(here, "..", "scripts");
const schema = JSON.parse(readFileSync(join(here, "..", "schema", "review.schema.json"), "utf8"));
const fixture = (name) => JSON.parse(readFileSync(join(here, "fixtures", name), "utf8"));

test("the fixture review.json passes the schema", () => {
  assert.deepEqual(validate(fixture("review.json"), schema), []);
});

test("a chosen visual with an empty because is refused", () => {
  const review = fixture("review.json");
  const [name] = Object.keys(review.visuals);
  review.visuals[name].because = "          ";
  assert.ok(validate(review, schema).includes(`review.visuals.${name}: has no because`));
});

test("more than four chosen visuals break the budget", () => {
  const review = fixture("review.json");
  const visual = Object.values(review.visuals)[0];
  review.visuals = { focus: visual, cost: visual, journey: visual, layers: visual, states: visual };
  assert.ok(validate(review, schema).includes("review.visuals: has more than 4 entries"));
});

test("missing and unknown fields are both named", () => {
  const review = fixture("review.json");
  delete review.trail;
  review.extra = 1;
  const problems = validate(review, schema);
  assert.ok(problems.includes("review: is missing trail"));
  assert.ok(problems.includes("review: has unknown field extra"));
});

test("the validator's command exits 1 and prints each problem", () => {
  const dir = mkdtempSync(join(tmpdir(), "review-validate-"));
  writeFileSync(join(dir, "review.json"), "{}");
  let output = "";
  assert.throws(() => execFileSync("node", [join(scripts, "validate.mjs"), "--review", join(dir, "review.json")], { encoding: "utf8" }), (error) => {
    output = error.stdout;
    return error.status === 1;
  });
  assert.match(output, /review: is missing title/);
});

// A throwaway repository with one commit, and a worktree change on top of it.
function repository() {
  const dir = mkdtempSync(join(tmpdir(), "review-facts-"));
  const git = (...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "CONTEXT.md"), "# Glossary\n\n**Trip**:\nA journey.\n");
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "base");
  return { dir, git, base: git("rev-parse", "HEAD") };
}

const facts = (args) => JSON.parse(execFileSync("node", [join(scripts, "facts.mjs"), ...args], { encoding: "utf8" }));

test("facts read an uncommitted worktree through a tree snapshot", () => {
  const { dir, git, base } = repository();
  writeFileSync(join(dir, "b.ts"), "export const b = 2;\n".repeat(3));
  writeFileSync(join(dir, "b.test.ts"), "test();\n");
  const index = join(dir, ".git", "snapshot-index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  execFileSync("git", ["-C", dir, "read-tree", "HEAD"], { env });
  execFileSync("git", ["-C", dir, "add", "-A"], { env });
  const tree = execFileSync("git", ["-C", dir, "write-tree"], { env, encoding: "utf8" }).trim();
  const result = facts(["--repo", dir, "--base", base, "--head", tree]);
  assert.equal(result.base, base);
  assert.deepEqual(result.files.map((f) => [f.path, f.kind]), [["b.test.ts", "test"], ["b.ts", "code"]]);
  assert.equal(result.totals.codeLines, 3);
  assert.equal(result.fullPage, false);
  assert.equal(git("status", "--porcelain").includes("b.ts"), true);
});

test("a glossary change makes the page full, and screenshots are passed through", () => {
  const { dir, git, base } = repository();
  writeFileSync(join(dir, "CONTEXT.md"), "# Glossary\n\n**Trip**:\nA journey.\n\n**Leg**:\nOne flight of a trip.\n");
  git("commit", "-qam", "glossary");
  const shots = join(dir, "shots.json");
  writeFileSync(shots, JSON.stringify([{ alt: "Home", shows: "The new list.", before: null, after: "/x.png" }]));
  const result = facts(["--repo", dir, "--base", base, "--head", git("rev-parse", "HEAD"), "--screenshots", shots]);
  assert.deepEqual(result.glossaryChanges.map((g) => [g.term, g.change]), [["Leg", "added"]]);
  assert.equal(result.fullPage, true);
  assert.equal(result.screenshots[0].alt, "Home");
});

function render(review) {
  const dir = mkdtempSync(join(tmpdir(), "review-render-"));
  const out = join(dir, "page.html"), file = join(dir, "review.json");
  writeFileSync(file, JSON.stringify(review));
  execFileSync("node", [join(scripts, "render.mjs"), "--facts", join(here, "fixtures", "facts.json"), "--review", file,
    "--glossary", join(here, "fixtures", "glossary.md"), "--out", out, "--checks", join(dir, "checks.txt")], { stdio: "ignore" });
  return readFileSync(out, "utf8");
}

test("the fixture page draws its change map as a grid, offline", () => {
  const page = render(fixture("review.json"));
  const map = fixture("review.json").changeMap;
  // Every part is a button in its area's band, untouched ones included.
  for (const p of map.parts) assert.match(page, new RegExp(`<button class="node ${p.state}"[^>]*data-id="${p.id}"`));
  assert.match(page, /class="band a1"><div class="bname"><span>⚙️<\/span>API service/);
  // Its links travel as data for the inlined script to draw.
  const links = JSON.parse(page.match(/data-links="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
  assert.equal(links.length, map.links.length);
  assert.doesNotMatch(page, /<script[^>]*src=|mermaid/i);
});

test("a part sits one column right of its deepest caller", () => {
  const review = fixture("review.json");
  review.changeMap = { parts: [
    { id: "a", label: "A", area: "api", state: "changed" }, { id: "b", label: "B", area: "api", state: "new" },
    { id: "c", label: "C", area: "database", state: "same" },
  ], links: [{ from: "a", to: "b", state: "new" }, { from: "b", to: "c", state: "same" }, { from: "a", to: "c", state: "same" }] };
  const page = render(review);
  assert.match(page, /--cols:3/);
  const cells = page.match(/<div class="band a2">.*?<\/div><\/div>(?=<\/div>|<div class="band)/s)[0].split('<div class="cell">');
  assert.match(cells[3], /data-id="c"/);
});

test("states draw as a table of moves, with when they happen", () => {
  const review = fixture("review.json");
  review.visuals = { states: { because: "This is here because a flight now moves between states.", of: "a later flight",
    states: [{ id: "read", state: "same" }, { id: "left out", state: "new" }],
    moves: [{ from: "read", when: "it ends before it starts", to: "left out", state: "new" }] } };
  review.skipped = [];
  const page = render(review);
  assert.match(page, /<th>When<\/th>/);
  assert.match(page, /<tr class="move new"><td>read<\/td><td>it ends before it starts<\/td><td>left out<\/td>/);
});

test("an area that review.areas does not name is refused", () => {
  const review = fixture("review.json");
  review.changeMap.parts[0].area = "kitchen";
  assert.ok(validate(review, schema).includes('review.changeMap.parts[0].area: "kitchen" is not one of review.areas'));
});

test("steps by area draw as lanes, and the example walks the same steps", () => {
  const review = fixture("review.json");
  review.visuals = { stepsByArea: { because: "This is here because the flow now crosses the API and the database.",
    steps: [{ area: "api", text: "Reads the email.", state: "same" }, { area: "database", text: "Saves the flight.", state: "new" }, { area: "api", text: "Replies.", state: "changed" }],
    example: { input: "A forwarded easyJet email", steps: ["The API reads it.", "One flight is saved.", "The reply lists it."] } } };
  review.skipped = [];
  assert.deepEqual(validate(review, schema), []);
  const page = render(review);
  assert.match(page, /class="lanes" style="--steps:3"/);
  // Only the areas the flow crosses get a lane.
  assert.equal(page.match(/<div class="lane /g).length, 2);
  assert.match(page, /For example: A forwarded easyJet email/);
  review.visuals.stepsByArea.example.steps.pop();
  assert.ok(validate(review, schema).includes("review.visuals.stepsByArea.example.steps: has 2 lines for 3 steps"));
});

test("the page carries both themes and a toggle", () => {
  const page = render(fixture("review.json"));
  assert.match(page, /<meta name="color-scheme" content="light dark">/);
  assert.match(page, /:root\[data-theme="dark"\]/);
  assert.match(page, /<button class="theme"/);
  assert.doesNotMatch(page, /Plan vs actual|acceptance/i);
});

test("the trail starts with the main task and each step follows an earlier one", () => {
  const review = fixture("review.json");
  review.trail.steps[1].follows = 4;
  review.trail.steps[0].role = "needed";
  const problems = validate(review, schema);
  assert.ok(problems.includes("review.trail.steps[1].follows: 4 is not an earlier step"));
  assert.ok(problems.includes("review.trail.steps[0]: should be the main task, following 0"));
});

test("the trail draws as a tree under what was wanted", () => {
  const page = render(fixture("review.json"));
  assert.match(page, /<div class="wanted"><span class="role">You wanted<\/span>Every reminder/);
  // Step 3 follows step 2, so it sits in step 2's list.
  assert.match(page, /<span class="n">2<\/span>.*?<ul><li><div class="link needed">\s*<div class="ntop"><span class="n">3<\/span>/s);
});

test("a step lists the files behind its parts", () => {
  const page = render(fixture("review.json"));
  assert.match(page, /<div class="files"><code title="api\/src\/reminders\/save\.ts">save\.ts<\/code><\/div>/);
});

test("a step's own files replace its parts' files", () => {
  const review = fixture("review.json");
  review.trail.steps[0].files = ["CONTEXT.md"];
  assert.deepEqual(validate(review, schema), []);
  const page = render(review);
  assert.match(page, /<div class="files"><code title="CONTEXT\.md">CONTEXT\.md<\/code><\/div>/);
  assert.doesNotMatch(page, /<div class="files"><code title="api\/src\/reminders\/save\.ts">/);
});

test("an edge step is accepted, and only what was done may name code", () => {
  const review = fixture("review.json");
  review.trail.steps[1].role = "edge";
  review.trail.steps[1].did = "Added `zone.ts` to remember the **home zone**.";
  assert.deepEqual(validate(review, schema), []);
  review.trail.steps[1].because = "The `save` call needs a zone.";
  assert.deepEqual(validate(review, schema), ["review.trail.steps[1].because: names code; say it in plain words"]);
});

test("checks.txt gives a skipped visual's reason as plain text", () => {
  const review = fixture("review.json");
  review.skipped = [{ visual: "layers", why: "Over budget: the **server** layer is in the change map." }];
  const dir = mkdtempSync(join(tmpdir(), "review-checks-"));
  const file = join(dir, "review.json");
  writeFileSync(file, JSON.stringify(review));
  execFileSync("node", [join(scripts, "render.mjs"), "--facts", join(here, "fixtures", "facts.json"), "--review", file,
    "--glossary", join(here, "fixtures", "glossary.md"), "--out", join(dir, "page.html"), "--checks", join(dir, "checks.txt")], { stdio: "ignore" });
  assert.match(readFileSync(join(dir, "checks.txt"), "utf8"), /^skipped layers: Over budget: the server layer is in the change map\.$/m);
});

test("the folder the page is made in never counts as part of the change", () => {
  const { dir, base } = repository();
  const out = join(dir, "pages", "one");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "review.json"), "{}\n");
  writeFileSync(join(dir, "pages", "kept.ts"), "export const kept = 1;\n");
  execFileSync("node", [join(scripts, "facts.mjs"), ...["--repo", dir, "--base", base, "--out", join(out, "facts.json")]]);
  const result = JSON.parse(readFileSync(join(out, "facts.json"), "utf8"));
  assert.deepEqual(result.files.map((f) => f.path), ["pages/kept.ts"]);
});

test("the output folder is made when it is not there yet", () => {
  const { dir, base } = repository();
  const out = join(dir, "pages", "new", "facts.json");
  execFileSync("node", [join(scripts, "facts.mjs"), ...["--repo", dir, "--base", base, "--out", out]]);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")).files, []);
});

test("an untracked link to a folder is not a changed file", () => {
  const { dir, base } = repository();
  symlinkSync(mkdtempSync(join(tmpdir(), "linked-")), join(dir, "node_modules"));
  assert.deepEqual(facts(["--repo", dir, "--base", base]).files, []);
});

test("the architecture document is the one named", () => {
  const { dir, git } = repository();
  const diagram = (to) => `# Architecture\n\n\`\`\`mermaid\ngraph LR; a-->${to}\n\`\`\`\n`;
  writeFileSync(join(dir, "ARCH.md"), diagram("b"));
  git("add", "-A");
  git("commit", "-qm", "diagram");
  writeFileSync(join(dir, "ARCH.md"), diagram("c"));
  assert.equal(facts(["--repo", dir, "--base", "HEAD", "--architecture", "ARCH.md"]).architectureChanged, true);
  assert.equal(facts(["--repo", dir, "--base", "HEAD"]).architectureChanged, false);
});
