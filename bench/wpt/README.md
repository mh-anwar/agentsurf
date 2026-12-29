# Ghost vs Web Platform Tests

Run from the repository root with Node 24 and the repo dependencies installed.

```sh
bench/wpt/setup.sh
heavy -- node bench/wpt/run.ts --dom own --out /tmp/own.json
heavy -- node bench/wpt/run.ts --dom jsdom --out /tmp/jsdom.json
node bench/wpt/run.ts --diff /tmp/own.json /tmp/jsdom.json
```

Use `--list` to print the selected paths without running pages. Use path substrings to focus a run, e.g. `dom/events/ xhr/formdata/`. Defaults are
`--jobs 6 --timeout 15000` (wall milliseconds per file). The diff prints shared
subtests that pass only on the left (<) or right (>). JSON records the file,
harness status and [name, status, optional diagnostic] per subtest. Zero means
success. A missing completion callback is a page error, never a passing test.

This is a single-window sample, not the WPT server. Discovery uses source filters
to skip obvious layout, driver, worker, server-script and frame dependencies.
It runs HTML and window-compatible .any.js / .window.js tests with META scripts
in classic scripts. It uses the first declared HTML query or hash variant when
present. There are no additional variants, generated headers,
HTTPS, secondary origins or workers. Some dependencies are indirect, so check
the harness status and reproduce failures before attributing them to the DOM.
Counts include reported subtests even on incomplete harnesses. A few generated
matrices account for most subtests.

The checkout lives under ~/.cache/agentsurf-bench. Only Ghost's permission-limited
child executes downloaded JavaScript, as page code. The parent serves static
fixtures on ephemeral loopback and forwards only same-origin GETs. No WPT
installation scripts, server code or browser drivers are used.
