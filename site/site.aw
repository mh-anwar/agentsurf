# Layout, accessibility and console checks of the built site.
#   node site/build.mjs && node dist/agentsurf.mjs test site/site.aw --base http://127.0.0.1:8099 --server 'node site/serve.mjs' --wait-url http://127.0.0.1:8099/agentsurf/
# engine: chrome
# console: clean
# each: path in /, /install/, /numbers/, /demo/, /capture/, /compare/, /compare/playwright-mcp/, /compare/chrome-devtools-mcp/, /compare/agent-browser/, /compare/browser-use/, /compare/lightpanda/
# each: dark in 0, 1

## ${path} dark=${dark} fits and is readable
emulate(390, 844, dark=${dark})
open('/agentsurf${path}')
expect(overflow=0); expect(audit=0); expect(role='heading', level=1)
emulate(1440, 900, dark=${dark})
expect(overflow=0); expect(audit=0)
