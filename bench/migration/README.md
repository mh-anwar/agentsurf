# Should the page diff move to native code?

A repeat view pairs unchanged lines in order. A changed header and footer can force
the old implementation to fill 3.6 million cells between them. The first fixture
changes those two lines around 1,900 unique row hashes. The second also moves
the first 37 rows to the end. The driver checks all reported changes and the
exact matched pairs from each matrix implementation on every iteration.

## Reproduce

From the repository root, after installing the development dependencies, run
`node bench/migration/run.ts`. Bun can run the same file. To include the two
optional native prototypes, install Rust and [Blood](https://github.com/anomalyco/blood)
separately and run the following from the root on Linux.

```sh
out=$(mktemp -d)
rustc -O bench/migration/align.rs -o "$out/rust-align"
(cd bench/migration && blood build --offline --release -o "$out/blood-align")
node bench/migration/run.ts "$out/rust-align" "$out/blood-align"
bun bench/migration/run.ts
```

To measure the previous implementation without changing the checkout, extract
the self-contained function from the original revision into the same temporary
directory and point a temporary copy of the driver at it.

```sh
git show 3076510:src/render.ts | sed -n '/^const ALIGN_CELLS = /,/^function approx/ { /^function approx/!p }' > "$out/original.ts"
sed -e "s#'../../src/render.ts'#'./original.ts'#" -e "s#'../../src/tree.ts'#'$PWD/src/tree.ts'#" bench/migration/run.ts > "$out/old.ts"
node "$out/old.ts"
bun "$out/old.ts"
```

## Example measurements

Median milliseconds of 15 samples after five warmups on Linux x86-64.
The full `alignLines` function takes strings and returns additions and removals.

| Runtime | Two edits, old | Two edits, new | Rotation, old | Rotation, new |
| --- | ---: | ---: | ---: | ---: |
| Node 24.24.0 | 25.611 | 0.050 | 25.139 | 1.151 |
| Bun 1.4.5 | 19.383 | 0.058 | 18.966 | 9.403 |

The second comparison isolates only the original longest common subsequence
matrix and traceback. All four versions start from prepared 32-bit row IDs
and use 16-bit lengths. The clock excludes compilation, process startup,
serialization, conversion between IDs and strings, and result checks.

| Matrix implementation | Ordered | Rotated |
| --- | ---: | ---: |
| Node 24.24.0 | 10.994 | 10.863 |
| Bun 1.4.5 | 10.578 | 10.557 |
| Rust 1.101.0 | 5.383 | 5.334 |
| Blood 0.0.26 | 5.424 | 5.423 |

Both native prototypes roughly halved the time for the old numeric loop.
The new TypeScript skips the matrix for unambiguous replacements and packs
32 columns at a time when exact alignment is needed. Neither native prototype
implements that newer algorithm. A fair comparison for a future native port
would include that algorithm, transfer costs, and the cost of distributing and
testing binaries for each platform. Keep production on Node for now.

These are CPU timings for one part of a repeat view. They say little about
page loads or whole sessions. In the earlier [live program study](../../docs/research/TOOLTIME.md),
the AgentSurf process used CPU for 7.1% of elapsed time. Even eliminating that
cost entirely would imply at most about 1.08× for that workload with all other
costs fixed. Skipping a browser trip changes those other costs.
