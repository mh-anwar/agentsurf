# Checking typography and layout

For a visual check, open the page and take the screenshot in one program. Chrome loads images and web fonts from the start, including fonts with several alternative sources.

```text
engine('chrome')
emulate(390, 844)
open('https://example.test/catalog')
overflow(clipped=1)
shot()
```

For a measurement alone, use `peek()` or `js()`. On a remote page, a program that reads `document.fonts`, measures text, or reads geometry can load fonts while leaving unrelated images blocked.

```text
open('https://example.test/catalog')
peek('[...document.fonts].map(f => [f.family, f.status])')
peek('document.querySelector("h1").getBoundingClientRect().width')
```

A font listed as `unloaded` may simply be unused at this viewport. If the position depends on images, include `shot()` before the measurement. To load both on every page, set `AGENTSURF_IMAGES=1` when starting agentsurf.

## Checking a page you already opened

After a text read, Chrome can restore skipped same-origin fonts with a single source in a readable stylesheet. It does this in the live document, preserving edits. A layout check waits up to five seconds for the current fonts, including a new face selected by a viewport change. Screenshots share that budget with images.

| Note | What to do |
| --- | --- |
| Web fonts were skipped | Chrome could not safely retry every source. Save any edits before running `reload(); shot()` in one call. |
| Web fonts are still loading | Repeat the measurement or screenshot after loading finishes. |
| A web font failed to load | Look at `network()` and `console()` for a failed request, a blocked origin, or a font decoding error. |

The browser still applies its content security policy and agentsurf still checks requests. A screenshot cannot recover text that the page already painted into a canvas with a fallback font.
