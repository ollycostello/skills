---
name: pr-content-visualiser
description: Draws one self-contained HTML page that explains, visually and without its code, how a pull request's changes produce its new behaviour. Run it on the current branch or a PR number.
disable-model-invocation: true
---

# PR content visualiser

One HTML page a developer opens to understand how a change works without reading its code. It explains; it never suggests changes, and there is nothing on it to act on. Three scripts do the mechanical work; you write `review.json`, the part only someone who has read the change can say. You never write HTML or layout. `SKILL` below means this skill's folder.

Everything runs with Node alone and offline (except `--pr`, which asks `gh`), and writes only to `<dir>`, so it works inside a sandbox.

## Inputs

- **What to draw.** With no argument, the current branch against where it left the default branch, uncommitted files included. With a PR number, that pull request.
- **`<dir>`**, where the page goes. Use the folder you were given. Otherwise make `$TMPDIR/pr-content-visualiser/<repo>-<branch or pr-n>/`.

## Steps

1. **Facts.**

   ```sh
   node SKILL/scripts/facts.mjs --repo . [--pr <n>] [--base <sha>] [--repository <owner/name>] [--glossary <path>] [--architecture <path>] [--screenshots shots.json] --out <dir>/facts.json
   ```

   Leave `--base` out to compare against the default branch. Pass a glossary, architecture document or screenshots list only if you were given one; without `--glossary` it looks for `CONTEXT.md`. Done when `facts.json` lists every file the change touches.

2. **The fixed fields.** Read [`schema/review.schema.json`](schema/review.schema.json), then write `<dir>/review.json` with `title`, `purpose`, `biggerGoal`, `outcome`, `areas`, `trail`, `changeMap` and `newNames`. Treat `facts.json` as true and restate none of it; read the diff, the PR description if there is one, and the glossary (the one you were given, else `CONTEXT.md`, else none). Done when every required field holds something true of this change.
   - `outcome` is one concrete case, before and after, as whoever uses the software meets it: real values, screens or output, not functions.
   - `areas` are the places this change's code runs, ordered from the user outwards: a screen, a server, a worker, a database, a build step, a third party. Name each in a few words for this repository and pick its `icon` from the schema's set. Use 1 to 5, only those the change's parts live in.
   - `trail` explains why this change exists and why each of its files had to change, the way you'd explain it to a teammate. `wanted` is the requirement in the asker's words: what has to be true for the user afterwards, and why it matters, in a sentence or two. Then up to 5 steps, each under the step that made it necessary (`follows`: its number, or 0 for the requirement):
     - Step 1 is the `main` task: the core of the requirement, in the layer where it starts, usually the stored data or the logic.
     - Each later step starts from what the step above it now demands: `needed` for a piece that step can't work without, `linking` for what carries its output onward (a new field passed from storage to the screen), `consistency` for a change elsewhere so the rest still agrees with it, and `edge` for a case that only shows up once the pieces are connected. Where the change has these layers, go in dependency order: data, then the plumbing, then screens, then edge cases.
     - `because` is the need that makes the step necessary, and answers "why change anything here at all?". For step 1 it is the requirement itself; for an `edge` step it is the case that came up. It never describes how the old code was shaped: if the step would still make sense with its `because` deleted, the `because` is describing code rather than a need.
     - `did` is what we built or changed for that need, and where. Name new files, functions or components in `code`, a few at most, and say what each is for. Don't recite what the diagrams show.
     - A glossary entry, doc line or test belongs inside the step that needed it. It gets a step of its own only when the requirement asked for it.
     - `parts` are the `changeMap` parts the step touched, and `files` are the files this step's need changed, which the page lists under it. A part's files can be split between steps. Every changed code file in `facts.json` appears under a step, normally only one; if you can't say what need put a file there, ask what else in the change depends on it.
     - The steps need not be the order the work happened in. They have to make clear to a reader why every changed file is there.
   - Take `wanted` and the needs from the issue, PR description and commit messages, then check them against the code: what each part now does and what depends on what. Leave out anything you can only guess, such as alternatives the author weighed.
   - `changeMap` is the change at a glance: at most 10 parts. A part is a module, the folder `facts.json` gives as each file's `module`; split a module into functions only when the change's point lies inside it. Add untouched parts (`state: "same"`) only where a changed part calls them or they call it directly, and only those that help explain the change. List each changed part's `files` from `facts.json`. Put each part in the area where it runs.
   - `newNames` lists names the change creates, or renames with a real change of behaviour. A plain rename stays out.
   - When `facts.json` lists `schemaFiles`, also write `storedData`: a sentence on what changes about the stored records and why, and one row per field added, changed or removed, saying in plain words what it holds and what happens to records saved before the change.

3. **The chosen visuals.** Go down the [trigger table](#trigger-table). For each row, decide whether this change meets its trigger. Meeting it puts the visual in `visuals` with a `because` saying why this change needs it; missing it puts `{visual, why}` in `skipped`. `visuals` holds at most four: when more triggers hold, keep the four that explain the change best and move the rest to `skipped` with "over budget" and what it would have shown. Done when every row of the table sits in exactly one of the two.

4. **The words.** Go through every string you wrote. Done when each one passes the [language rules](#language-rules).

5. **Validate.**

   ```sh
   node SKILL/scripts/validate.mjs --review <dir>/review.json
   ```

   Done when it exits 0. Each line it prints names a field to fix.

6. **Render.**

   ```sh
   node SKILL/scripts/render.mjs --facts <dir>/facts.json --review <dir>/review.json [--glossary <glossary>] --out <dir>/page.html
   ```

   If you were given a file name for the page, pass that as `--out` instead. The renderer writes `checks.txt` beside the page: words marked as terms that aren't in the glossary, avoided words, files a part names that the diff doesn't touch. Done when every line of `checks.txt` other than the `skipped` ones is fixed in `review.json`, it validates, and the page is drawn again.

7. **Hand it over.** If you were given `<dir>`, give the page's path and stop: publishing it is someone else's job. Otherwise open it (`open` on macOS, `xdg-open` on Linux) and give the path. Done when the path is given.

## Trigger table

| Visual | Include it when the change… |
| --- | --- |
| `journey` | adds or changes a step a person takes through screens or commands |
| `inputToRecord` | changes what gets saved or produced from an input, such as an email, a file or a request |
| `stepsByArea` | has a main flow that crosses two or more areas. Up to 6 steps, each in its area's lane. Add `example` when one concrete input, traced through the same numbered steps, makes the flow easier to follow |
| `shapeBeforeAfter` | merges, splits or moves a job between parts |
| `layers` | touches three or more layers, from what the user sees to where it is stored |
| `states` | adds, removes or rewires the states of something |
| `focus` | has one thing worth a human's check that the rest of the page makes easy to miss: a shared rule that now behaves differently for cases nobody mentioned, existing data read or rewritten another way, a guess or fallback, something that can't be undone, or what leaves the system (privacy, security). Not a new log line or other small addition. It points the thing out; it never says what to change |
| `cost` | adds calls to a paid or rate-limited service |

The page always draws, from `facts.json`: screenshots, glossary changes, stored data shape, config and packages, the change map, where the lines went, new names and word-level diffs of docs. They are not yours to choose.

## Language rules

Write the way you'd explain the change to a clever friend who has never seen the code: full, natural sentences that keep their connecting words. Say "we" for the change ("we now keep the way home"). Clear beats short. Describe what the code now does; never judge it or propose another way.

> **Good:** "This is here because we changed what gets saved from a forwarded confirmation: a second flight, the trip's end date and arrival days."
>
> **Too clipped:** "changes what gets saved from a forwarded Confirmation: a second flight, the Trip end date, and arrival days."

- A trail `because` states a need. Good: "The issue asks each kind of booking to show its own headline facts, not just flights." Not: "The sheet took its first two facts as tiles, so a mapping could not ask for a different order." The second is about the old code, and leaves the reader asking why anyone wanted a different order.
- Every `because` and `why` is one full sentence that stands on its own, starting with a capital.
- `**term**` marks a glossary term where the sentence names that concept in the codebase, in normal sentence case. Use the term instead of a word the glossary lists under `_Avoid_`. An ordinary word that happens to be a term stays unmarked. A plural counts as the term. With no glossary, mark nothing.
- `` `code` `` marks a name from the diff: a function, type, property, file or log line. Prose explains what it does; leave identifiers and field names to the diagrams, except in a trail step's `did`.
- `focus.what` says, in plain words, what changed that is easy to miss, why it matters, and exactly what to check. For example: "Every confirmation's times go through the same reader, not just flights, and it now reads "+1" after a time as the next day rather than as one hour ahead of UTC. Check that no hotel or train confirmation we read writes its offset that way."
- Labels (in `changeMap`, `shapeBeforeAfter` and `stepsByArea`) are plain text with no markup: a glossary term or a code name. Diagram text is at most eight words per step; an `example` line may run to a sentence.
- Spell out shorthand the code uses: "time zone", not "zone"; "the time it arrives", not "arrival instant".
