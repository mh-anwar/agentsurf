# The website

Plain HTML and CSS, built by one script without dependencies, published by `.github/workflows/pages.yml`.

```sh
node site/data.mjs     # raw results named in data/sources.json -> data/figures.json
node site/build.mjs    # figures + src/ -> _site/, the figure blocks in README.md, assets/demo-*.svg
node site/serve.mjs    # preview on http://127.0.0.1:8099/agentsurf/
```

**After a new benchmark run:** point `data/sources.json` at the new report, run the first two commands, and
`node scripts/chart.mjs` for the README's two charts (its first lines say how). `sources.json` also names the commit of agentsurf that was tested. If a sentence such as "accuracy is a tie" is no longer true with
the new figures, the build stops and names it. Sentences about differences are checked against the paired test of `bench/public/stats.ts`, not against medians alone.

Never type a benchmark figure into a page: use a `{{name}}` from `build.mjs`. The few that come from a report's text (refused
commands, tasks answered without a page) are in `src/pages/numbers.html` and `src/pages/compare/agent-browser.html`; check them by hand.

`site.aw` has the layout, contrast, accessibility and console checks; its first lines say how to run it.
The font is Zen Kaku Gothic New, under the SIL Open Font License (`assets/fonts/`).

The canonical site is https://agentsurf.mohammadanwar.dev/. To publish the static output with an authenticated Cloudflare account, run `node site/build.mjs && wrangler deploy --config site/wrangler.jsonc` from the repository root. The GitHub Pages workflow also publishes a mirror.

The build embeds the root `server.json` in [ai-catalog.json](https://agentsurf.mohammadanwar.dev/ai-catalog.json)
using the [PulseMCP directory format](https://www.pulsemcp.com/api). This describes the local npm server.
Building the site never submits the catalog.

`worker.mjs` serves the files and takes the [count of installs](../docs/TELEMETRY.md). Its table is in `counts.sql`: `wrangler d1 execute agentsurf-counts --remote --config site/wrangler.jsonc --file site/counts.sql`. `node scripts/installs.mjs` shows the totals.
