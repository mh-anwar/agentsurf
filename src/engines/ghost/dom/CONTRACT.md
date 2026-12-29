# The built-in DOM: how the parts fit

Each `install*` function is stringified and evaluated in the page's own V8 context (see the rules at the top of `events.ts`):
no imports, nothing referenced outside its body, erasable TypeScript only. `K` is the shared kernel, `K.S` its symbols, `host`
the only way out. Page code must never receive `K`, `host`, a host function, or any object made in the host's realm (that is a
way out of the sandbox): only primitives cross over, and byte arrays the page side made.

Order: events, nodes, select, parse, css, html, forms, window, xpath, page. A part may use what a later part puts on `K` once a page runs.

| on `K` | from | meaning |
|---|---|---|
| `create(doc, tag, ns, prefix, quiet, is?)` | html | new element of the right class. `quiet`: no custom element constructor now (parser, clone) |
| `contentOf(el)` | html | a `<template>`'s content fragment, otherwise `el` itself |
| `append(parent, node, ref?)` | nodes | the parser's insert: no checks. Connects, registers ids, runs `K.inserted[tag]` |
| `insert`, `take`, `refill`, `after`, `kidsOf`, `everyNode`, `clone` | nodes | tree work |
| `el[S.attrs]` | nodes | attribute records `{ name, v, ns, pre, local, node: null }`; `attrOf(el, name)`, `attrNode(el, record)`, `setAttr(...)` |
| `stateOf(el)` | nodes | what an element carries beyond the tree |
| `ver` | nodes | bumped on every tree or attribute change; cache against it |
| `selector(text)`, `matches`, `select` | select | compiled selectors `{ test(el, scope), spec, key, pseudo }` or null when invalid |
| `fragment(html, contextEl)` | parse | DocumentFragment (owner: the context's document). Its scripts never run: `stateOf(script).started = true` |
| `parseInto(doc, html)` | parse | a whole document, no scripts run (DOMParser, createHTMLDocument) |
| `parser(doc, html, hooks)` | parse | the page's own document, see parse.ts |
| `serialize(node)`, `serializeNode(el)`, `parseXml(text, type)`, `toXml(node)` | parse | inner and outer HTML; XML both ways |
| `inlineStyle(el)`, `sheetList(root)`, `sheetOf(el)`, `linkSheet(el, css, url)` | css | `el.style`, `styleSheets`, a `<style>`'s or `<link>`'s sheet |
| `setHandler(el, type, value)`, `fire(target, type, init, Class)`, `report(error)`, `err(name, msg)` | events | |

`host` gives: `perf()`, `now()`, `error(text)`, `url(href, base)` (newline-joined parts or undefined), `entities(text, inAttribute)`
(decoded text), `load(kind, url, cb)` with `kind` `'script' | 'style'` and `cb(error | null, text, finalUrl, status)`.
