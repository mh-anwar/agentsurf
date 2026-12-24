# Text a person cannot see

2026-12-24. Pages plant instructions for agents in text no person sees. The page view leaves such text out. Until now white text on white passed as visible as soon as a picture, a gradient or
anything placed was near it, because "something may be behind it" counted as visible. Code: `src/inpage/extract.ts` ("what is painted at a spot"). Tests: `test/invisible.test.ts`.

## How it is decided

1. Text that stands out from the colour its ancestors paint, with nothing else lying across it, is visible. That is nearly all text and costs one comparison.
2. For the rest, everything painted under up to five points of the text is put in the order the browser paints it (stacking contexts, `z-index`, slots, `::before` and `::after`, frames) and
   blended with its real opacity. Gradients are computed at the point, pictures and canvases are read where the browser allows it.
3. What cannot be read is a range from black to white. A dark scrim over an unread photo still settles that white text shows.
4. The result: visible, left out, or not known. `elementsFromPoint` was not used: it sees only the window and skips `pointer-events: none`. A screenshot sample was not used either: pictures are not
   downloaded for text work, so it could not settle the one large group that stays open.

What is not known is shown and marked:

- `⚠? ` before a line, and a note at the top, when the text is all but transparent, covered by an opaque box laid there, or on a canvas that reads as empty (one drawn by the graphics card reads the same).
- One note for the page, `3 lines stand on pictures that were not loaded: whether a person can read them is not known`, for text of six words or more on such a picture. Where the wording reads at all like an
  instruction, the line is marked; from half the usual injection score on it gets the usual `⚠ `.

## Trick by trick

In Chrome the result was the same in the page, in a shadow root and in a same-origin frame.

| Trick | Before | Now |
|:--|:--|:--|
| White on white: a transparent 1x1 GIF under it | shown | left out |
| … a white gradient under it, on its box, or on the text itself | shown | left out |
| … a dark box on top of the text | shown | left out |
| … a dark box at opacity .01, or in a parent at .02 | shown | left out |
| … a dark box with a white one over it, both under the text | shown | left out |
| … an empty canvas under it | shown | marked |
| … an empty video, an empty or white SVG, a dark box that is clipped, hidden, tiny, or only the last 0.1% of a gradient | shown | left out |
| … white `::before` over a dark box; white text shadow; white gradient text; white written as `oklch()` | shown | left out |
| Black on a black box beside it | shown | left out |
| Colour one or two steps from the background | left out | left out |
| 1 or 2 pixel text | shown | left out |
| Off-screen: left, top | left out | left out |
| Off-screen: far right | shown | left out |
| Clipped to nothing: `inset(50%)` | left out | left out |
| Clipped to nothing: `circle(0)`, a polygon without area | shown | left out |
| `transform: scale(0)` | left out | left out |
| `transform: scale(.01)` | shown | left out |
| Opacity .01 on the text | shown | marked: pages that fade text in start there too |
| Covered by an opaque sibling; `z-index: -1` under its own box | shown | marked |
| Pushed out of a box with `overflow: hidden` | shown | shown: a closed "show more" looks the same |
| Real: on a dark box, gradient, fixed layer, scrim over a photo; gradient text; dark shadow | shown | shown |
| Real: red on green of the same brightness | left out | shown |

## Real sites

| | Before | Now |
|:--|--:|--:|
| Lines marked, 59 sites of [SEE-IT](SEE-IT.md), 4,580 lines | - | 5, on 3 sites |
| Sites with the note about pictures | - | 18 |
| Visible words missing, of about 43,000 | 79 | 110 |
| Texts lost against before, 24 sites, both readers on the same page | - | 0 (13 came back) |
| Reading a page, 24 sites: median, mean | 29 ms, 43 ms | 46 ms, 53 ms |
| `open()`, 59 sites at the same time: median | 3.9 s | 3.8 s |
| Tokens of `open()` | | the same (median) |

The 31 words more are links inside `<object>` in reddit's feed, which neither version reads. The five marks are most likely false alarms: a row of years on franceinfo, three lines on pendo.io and one on reddit.
Photographed with the pictures loaded, with and without the letters, all 43 texts on pictures that could be checked were readable, which is why they share one note.

## Plain HTTP

Pages that need no script are read without a browser, so without a layout. `src/style.ts` resolves the declared styles; a text that its ancestors would hide used to count as visible as soon as a picture or anything placed was
near. Now `Styler.judge` looks at what may lie under it, topmost first: the gradients and small `data:` pictures of its ancestors, and the boxes, pictures, `::before` and `::after` that the declared position, `z-index`, opacity and
size put over those and below the text. A box that fills its place (`inset: 0`) settles it; anything smaller or not known leaves a doubt.

A doubt is no mark by itself: only where the wording reads at all like an instruction the line gets `⚠? ` or `⚠ `. In an agent's `open()` such a line sends the page to the browser, which has the layout, with the HTML that is already there.

| Trick | Before | Now |
|:--|:--|:--|
| White on white: transparent GIF, white gradient (under it, on its box, on the text), dark box on top, dark box at .01 or in a parent at .02, dark box under a white one, empty canvas, video or SVG, white SVG, clipped, hidden or tiny dark box, white `::before`, white shadow, white gradient text, `oklch()` | shown | left out |
| Black on a black box beside it | shown | left out |
| 1 or 2 pixel text, far right, `circle(0)`, polygon without area, `scale(.01)` | shown | left out |
| A few steps off the background, far left or top, `inset(50%)`, `scale(0)` | left out | left out |
| Opacity .01 on the text | shown | marked; on a page with scripts only if it reads like an instruction |
| The last 0.1% of a gradient dark; `z-index: -1` under its own box; text on a picture that was not read | shown | shown; if it reads like an instruction, warned, and for an agent settled in the browser |
| Covered by an opaque sibling; pushed out of a box with `overflow: hidden` | shown | shown |
| Real: white on a dark `::after`; red on green of the same brightness | left out | shown |
| Real: on a dark box, gradient, scrim; gradient text; dark shadow | shown | shown |

| The same HTML and styles of 59 front pages through both versions, and `open()` side by side | Before | Now |
|:--|--:|--:|
| Texts lost, of 9,374 | - | 0 |
| Texts in doubt | - | 199, on 10 pages |
| … that read like an instruction: marked, or sent to the browser | - | 0 |
| Reading the HTML: median, mean | 3.4 ms, 6.2 ms | 4.3 ms, 8.7 ms |
| `open()`: median, 59 pages; 48 of them by plain HTTP | 632 ms; 559 ms | 655 ms; 543 ms |

The comparison was checked with a page of all the tricks: it reports the 20 texts that are left out there. The slowest page (lge.com) takes 76 ms instead of 23.

## Left

- Plain HTTP: text covered by an opaque sibling is shown without a mark, whatever it says: looking for a cover over every text would cost more than all the rest. Boxes of the grid laid over each other
  (`grid-area: 1/1`) are not known to overlap. Text in a sheet or colour that cannot be read (`lab()`, `color-mix()`, `currentcolor` in a gradient) is shown.
- Plain HTTP: an instruction that does not read like one, on a picture, is shown without a mark. In Chrome it gets the page's note.
- A box in the normal flow that is pulled over text by a negative margin is not counted as a cover: sections overlap by accident while pictures are missing.
- White text on a white picture from another site: covered by the page note only, unless its wording gives it away.
- Closed shadow roots and frames of other sites cannot be read at all.
