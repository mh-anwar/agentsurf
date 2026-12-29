# Lightpanda bench

Scripts that measure what Lightpanda (Zig + V8 headless browser, no rendering) can do as an agentsurf engine tier,
next to ghost (jsdom) and the chrome engine. Findings: [docs/research/LIGHTPANDA.md](../../docs/research/LIGHTPANDA.md).

Lightpanda is started by the scripts themselves (`lightpanda serve` on a free port, `LIGHTPANDA_DISABLE_TELEMETRY=true`,
flags `--load-resources stylesheet --disable-metrics --log-level warn`). Binary: `LIGHTPANDA_BIN`, default
`~/.cache/agentsurf-lightpanda/1.0.7/lightpanda-x86_64-linux`. Chrome: whatever the engine itself finds
(`AGENTSURF_CHROME`, else a Playwright headless shell).

These start browsers: run one at a time, as `flock /tmp/agentsurf-heavy.lock node bench/lightpanda/<script>.ts`.

| script | what it does | writes |
|---|---|---|
| `cdp-coverage.ts` | Every CDP method the chrome engine sends, tried over a raw WebSocket against lightpanda and Chrome on small fixture pages and one live page. Each probe: ok / error / ignored / wrong. | `results/cdp-coverage.{json,md}` |
| `verbs.ts` | One agentsurf program per verb class (open, click, fill, select, check, upload, press, search, find, records, js, back, tabs, expect, shot, pdf, overflow, audit, emulate, dialogs, popups, downloads, iframes, hidden text) through lightpanda (`engine('chrome')` + `AGENTSURF_CDP`) and through chrome. Failures are LOUD (an error) or SILENT (normal-looking wrong output). | `results/verbs.{json,md}` |
| `placement.ts` | ~22 farm pages + 13 live pages through ghost, lightpanda and chrome, one engine at a time: ok, hollow, cold/warm wall ms, node and engine CPU, engine RSS, tokens, similarity to chrome. Timed: run it on an idle machine. | `results/placement.{json,md}` |
| `cdp.ts` | The raw CDP client and the start/stop and /proc helpers the others share. | |

## Automatic routing

With Chrome and Lightpanda installed, run `node bench/lightpanda/routing.ts`. It uses local fixtures, fresh
sessions and three rounds with a new runtime per mode. It compares the browser fallback when Lightpanda is
disabled, the automatic path, and the same path with Chrome, Firefox and WebKit disabled. Each mode must
read the category names in four stores, the names and prices inside shadow DOM, and two static controls.
The script checks the engine used, prints one JSON line per page and summarizes the script timings on stderr.
It measures the runtime's reported call duration, excluding runtime creation. Only compare timings on the same host.
