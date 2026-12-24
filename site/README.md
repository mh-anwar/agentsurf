# The website

Plain HTML and CSS, built by one script without dependencies, published by `.github/workflows/pages.yml`.

```sh
node site/data.mjs     # raw results named in data/sources.json -> data/figures.json
node site/build.mjs    # figures + src/ -> _site/, the figure blocks in README.md, assets/demo-*.svg, docs/launch/
node site/serve.mjs    # preview on http://127.0.0.1:8099/agentsurf/
```

**After a new benchmark run:** point `data/sources.json` at the new report, run the first two commands, and
`node scripts/chart.mjs <report>/results.jsonl` for the README's chart. If a sentence such as "accuracy is a tie" is no longer true with
the new figures, the build stops and names it.

Never type a benchmark figure into a page: use a `{{name}}` from `build.mjs`. The few that come from a report's text (Allrecipes, refused
commands) are in `src/pages/numbers.html` and `src/pages/compare/agent-browser.html`; check them by hand.

`site.aw` has the layout, contrast, accessibility and console checks; its first lines say how to run it.
The fonts are Dela Gothic One and Zen Kaku Gothic New, both under the SIL Open Font License (`assets/fonts/`).
