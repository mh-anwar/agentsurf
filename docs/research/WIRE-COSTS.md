# The cost of a browser-free call

Measured on Linux x64, Node 24.24.0, 24 CPUs, one-minute load 8.0 to 7.8.
Baseline `baa177b`. One process per version for the native pool, a fresh session per
read, wire pinned, private addresses enabled, loopback HTTP, unique URLs and
`Cache-Control: no-store`. Two warmups, then 15 paired rounds in alternating order.
All returned text matched byte for byte, including CLI and MCP. Medians in ms.

| Work | Before | After |
| --- | ---: | ---: |
| Fresh CLI process, helper disabled | 163.24 | 129.08 |
| Fresh CLI client, helper already running | 38.78 | 39.90 |
| Fresh stdio MCP through initialize | 111 | 78 |
| Same MCP through tools/list and one web call | 149 | 119 |
| 93-byte article | 1.16 | 1.09 |
| 15,000 three-cell rows, 1,072,795 bytes | 187.29 | 80.08 |
| 5,000 links, one per paragraph, 202,780 bytes | 37.44 | 35.70 |
| JSON array of 15,000 records, 1,297,781 bytes | 26.71 | 24.55 |
| Ten concurrent article sessions, whole batch | 5.14 | 5.11 |
| Native worker running peak RSS, median in MiB | 712 | 387 |

The CLI and MCP opened the article. The inherited Node compile cache was unset
on both sides. A new process can reuse compiled code after the first launch.
A first install still has to compile it. The cache lives in `~/.cache/agentsurf`
unless Node's cache options are set. Helper clients still pay for a Node process
and IPC. Their difference and that of ten concurrent reads are within observed
variation. RSS includes all four workloads, allocator slack and GC timing.
Median heap in use just after the table fell from 481 to 149 MiB. These are
samples before collection, not sizes of retained objects.

## Where time went

Separate V8 CPU profiles covered the CLI, helper, stdio and mixed native reads.
Of 1,647 non-idle baseline native samples, 238 were in injection scoring and
160 in GC. After the changes, 64 of 4,864 were in scoring. The latter profile
ran more rounds. A separate 6,000-line scoring comparison took 38.0 to 4.0 ms.
The same global expressions now run directly, and only urgent text is split
into sentences. The rules, weights and context checks are unchanged.

Separate stage probes at load 6.6 to 7.6 gave the following medians in ms.
They used source modules, a warm Undici agent, 15 local parse/compile samples
and 21 HTTP samples. They cannot be added to reconstruct the packaged timings.

| Stage | Article | Table | Links |
| --- | ---: | ---: | ---: |
| Loopback request through body bytes | 0.20 | 1.49 | 0.77 |
| htmlparser2 with general DOM | 0.020 | 72.70 | 10.20 |
| DOM to document including style checks | 0.019 | 33.26 | 4.08 |
| Direct tokenizer callbacks to document instead of both passes | 0.017 | 62.75 | 8.70 |
| Compile before skipping rows past the limit | 0.036 | 97.65 | 28.07 |
| View at budget 4,000 | 0.021 | 13.23 | 3.44 |
| Serialize page alone | 0.003 | 3.17 | 1.79 |

Parsing a two-step DSL program averaged 0.009 ms. The native API disables
Atlas and shared page caching. CLI and MCP measurements include their normal
session infrastructure. There was no clear CPU hotspot in Atlas, IPC or DSL.
A change to skip deduplication for single links saved only 0.13 ms in 35
pairs and was discarded. Large inputs are still CPU-bound. The next useful
experiment is profiling styled tables where the linked DOM remains necessary.

## Dependency decisions

Bytes are the sum of esbuild's bytesInOutput across packaged JS, before
compression. Import ms are medians of five isolated, uncached Node imports
of the installed package, including its dependencies. They overlap and
**are not additive**. Bundling eliminates file resolution and prunes code,
especially Undici's public index. A zero in the bytes column means external
or absent. Optional modules have no import or per-page work on these reads.

| Package | Bytes | Import ms | Decision and per-page use |
| --- | ---: | ---: | --- |
| undici | 684847 | 64.6 | Keep pooling, connection policy hooks, proxy, TLS and HTTP/2. Request times above, 3.26 ms for JSON. |
| htmlparser2 | 30952 | 26.5 | Keep tokenization, entity events and implied closes. Own the plain tree builder. |
| entities | 31022 | 15.9 | Keep named and numeric decoding. No references in timed inputs. |
| domhandler | 6417 | 2.5 | Keep for rich HTML and XML. Included in the DOM stage, bypassed on plain reads. |
| domelementtype | 688 | 1.2 | Keep DOM node constants. |
| domutils | 19818 | 12.4 | Keep selector traversal helpers. No selectors on these pages. |
| dom-serializer | 42716 | 11.2 | Transitive via domutils. No serialization calls here. Investigate pruning at build time before writing a replacement. |
| css-select | 24005 | 23.5 | Keep for hiding rules, unused for plain markup. |
| css-what | 11058 | 2.6 | Keep selector grammar. No per-page calls here. |
| nth-check | 1375 | 2.4 | Keep positional selectors. No per-page calls here. |
| boolbase | 59 | 1.1 | Keep selector predicates. No per-page calls here. |
| gpt-tokenizer | 0 | — | Development only. Runtime already estimates token costs locally. |
| jsdom | 0 | 245.0 | Optional Ghost child only, 8.9 MiB package on disk. Keep off this path. |
| unpdf | 0 | 1.7 | Optional PDF.js loader, 2.5 MiB package. Keep. Import excludes first PDF decoding. |
| playwright-core | 0 | 219.0 | Optional driver peer, 14 MiB package. Keep lazy. |

The installed jsdom tree also brings in parse5 and its stream parser, saxes,
xmlchars, XML serialization and name validation, WHATWG URL/MIME, TR46,
punycode, Web IDL conversions, data URLs, encoding sniffing, Exodus bytes,
character entities, BCP 47 parsing/matching, character tests, custom element
name checks, decimal.js, lru-cache, tough-cookie, tldts and its core, entities
and Undici. These stay outside the wire bundle as jsdom dependencies. Its
import time includes their eager initialization. Unpdf has no declared
runtime children. No new dependency is needed.

The direct builder accepts ordinary text, tables and links. Markup needing
visibility, metadata, pictures, scripts or unsupported elements goes through
the established DOM path. Compared full document objects for all 55 tracked
HTML files and 20,000 seeded fragments with malformed tags, entities and
mixed content. Five files and 12,349 fragments used the direct path. The
others fell back. Also compared 2,000 generated table compilations per
compiler change, including a block limit of one and visibility flags.
