# pr-content-visualiser

One self-contained HTML page that explains how a pull request's changes
produce its new behaviour, visually and without its code. The agent writes
`review.json`; the scripts work out the rest from the diff and draw the page,
in light and dark with a toggle.

- `SKILL.md`: the steps, from the facts to `page.html`, with how to write
  `review.json`.
- `schema/review.schema.json`: the shape of `review.json`.
- `scripts/facts.mjs`: everything the diff can say, as `facts.json`. Without
  `--head` it reads the working tree, uncommitted files included, and writes
  nothing into `.git`, so it runs inside a sandbox. `--pr <n>` asks `gh` for a
  pull request's commits instead.
- `scripts/validate.mjs`: checks `review.json` against the schema, refuses a
  chosen visual without a `because`, and an area that `areas` doesn't name.
- `scripts/render.mjs`: writes the page with its stylesheet, screenshots and
  scripts inlined, so it needs no network to read.
- `template/page.css`: GitHub's light and dark palettes as tokens.
- `template/graph.js`: draws each diagram's links once the browser has laid out
  its parts.
- `template/theme.js`: the theme toggle, run in `<head>`.

By hand:

```sh
node scripts/facts.mjs --repo <checkout> [--pr <n>] --out facts.json
# write review.json
node scripts/validate.mjs --review review.json
node scripts/render.mjs --facts facts.json --review review.json [--glossary CONTEXT.md] --out page.html
```
