# Reading a page with a small text update

Run `node bench/text/run.ts 12` after installing the development dependencies.
The loopback server changes the answer on every visit. The test checks the value,
the engine and the exact sequence of document and data requests. It rotates
engine order and excludes one warmup per case. Each engine has a separate
session. The measured time includes a fresh navigation and a text assertion
through the native API. Creation and shutdown of the pool are outside the timer.
Unavailable optional engines are identified at startup.

Median milliseconds from 12 measured rounds with Node 24.24.0 on Linux x64.
All 144 calls passed. The first case sets a literal, the second fetches plain
text through a promise chain and the third awaits JSON and reads a nested field.

| Route | Literal | Text GET | JSON GET |
| --- | ---: | ---: | ---: |
| Automatic, built-in HTTP reader | 1.90 | 2.76 | 2.27 |
| Lightpanda 1.0.7 | 95.65 | 96.82 | 96.78 |
| Ghost | 19.50 | 17.66 | 15.55 |
| Chromium 159 | 93.68 | 94.12 | 93.81 |

These are deliberately small, supported documents. Engine setup, settling
and the cost of maintaining a live DOM affect the other routes. These results
cannot predict how often a real site qualifies or how long a framework app
will take. The [account benchmark](../authenticated/README.md) covers the same
decision inside a longer program with changing account state.

## How much does the compiler matter?

`node bench/compiler.ts` runs three independent CPU measurements. Parse the
HTML once before measuring compilation and compile the table once before
measuring search. Each sample checks the resulting controls or search hits.
The table gives medians of seven samples after two warmups on the same Node
version, before (3076510) and after the indexes were added. To compare an
older checkout, copy the driver into its bench directory.

| Work | Before (ms) | After (ms) |
| --- | ---: | ---: |
| Compile 6,000 forms with distinct product IDs | 1,598.43 | 40.08 |
| Compile 6,000 links repeated twice on a line | 200.70 | 34.65 |
| Find the last 40 matches in a table of 6,000 rows | 153.98 | 20.62 |

Form ordinals are counted by submission identity. Repeated links keep the
positions of earlier names, including the next candidate when a longer label
replaces the first. Search computes the numeric column count once per row
for the current query. None of these indexes persist across documents.

See the [Node, Bun, Blood and Rust comparison](../migration/README.md) for
the separate cost of comparing two observations of the same page.
