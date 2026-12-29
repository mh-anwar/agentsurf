import test from 'node:test';
import assert from 'node:assert/strict';
import { createGhostEngine } from '../src/engines/ghost/index.ts';
import { serve, html, makeCtx, textOf, byId } from './ghost.helpers.ts';

// Exercise page-visible behavior in the actual child, without a WPT checkout.
async function check(script: string, expected: unknown[]) {
  const srv = await serve({ '/': html(`<output id="result"></output><script>
    const error = fn => { try { fn(); } catch (e) { return e.name; } };
    (async () => { ${script} })().then(value => document.querySelector('#result').textContent = JSON.stringify(value));
  </script>`) });
  const engine = createGhostEngine({});
  try {
    const page = await engine.open(makeCtx(), { url: srv.url + '/' });
    assert.equal(textOf(byId(page.doc!.root, 'result')), JSON.stringify(expected));
  } finally {
    await engine.close();
    await srv.close();
  }
}

test('FormData keeps textarea newlines, submit order, and file metadata', () =>
  check(`
    const f = document.createElement('form');
    f.innerHTML = '<textarea name="bio" dirname="direction" dir="rtl">a\\nb</textarea><input name="go" type="image"><input name="end">';
    const data = new FormData(f, f.querySelector('[type=image]'));
    const entries = [...data];
    data.set('photo', new File([], 'one', {lastModified: 50}), 'two');
    return [entries, data.get('photo').lastModified, error(() => new FormData(f, f.lastChild)),
      error(() => new FormData(f, document.createElement('button'))), error(() => data.append('a', 'b', 'c'))];
  `, [[['bio', 'a\nb'], ['direction', 'rtl'], ['go.x', '0'], ['go.y', '0'], ['end', '']], 50, 'TypeError', 'NotFoundError', 'TypeError']));

test('iterators keep their cursor on misses and retarget when the filter removes a node', () =>
  check(`
    const root = document.createElement('div');
    root.innerHTML = '<b></b><i></i>';
    const it = document.createNodeIterator(root, 1, node => {
      if (node.localName === 'b') node.remove();
      return NodeFilter.FILTER_ACCEPT;
    });
    const names = [it.nextNode().localName, it.nextNode().localName, it.referenceNode.localName, it.nextNode().localName];
    const walker = document.createTreeWalker(root, 1, () => walker.nextNode());
    return [...names, it.nextNode(), it.previousNode().localName, error(() => walker.nextNode())];
  `, ['div', 'b', 'div', 'i', null, 'i', 'InvalidStateError']));

test('Range boundaries reject invalid edits without changing the selection', () =>
  check(`
    const doc = document.implementation.createHTMLDocument();
    const range = doc.createRange();
    const own = range.startContainer === doc;
    const text = doc.createTextNode('hello');
    range.selectNodeContents(text);
    return [own, error(() => range.setEnd(text, -1)), error(() => range.setStart(doc.doctype, 0)),
      error(() => range.comparePoint(document, 0)), range.intersectsNode(document), String(range)];
  `, [true, 'IndexSizeError', 'InvalidNodeTypeError', 'WrongDocumentError', false, 'hello']));

test('reflected keywords canonicalize on read and distinguish missing from invalid values', () =>
  check(`
    const img = new Image();
    img.dir = 'RTL';
    img.crossOrigin = 'bogus';
    const mode = img.crossOrigin;
    img.crossOrigin = null;
    const button = document.createElement('button');
    const missing = button.formMethod;
    button.formMethod = 'other';
    return [img.dir, img.getAttribute('dir'), mode, img.crossOrigin, img.loading, missing, button.formMethod];
  `, ['rtl', 'RTL', 'anonymous', null, 'eager', '', 'get']));

test('editor ranges follow splits, character edits, normalization and removals', () =>
  check(`
    const el = document.createElement('article');
    el.textContent = 'abcde';
    const r = document.createRange();
    r.setStart(el.firstChild, 1);
    r.setEnd(el.firstChild, 4);
    const tail = el.firstChild.splitText(2);
    tail.insertData(1, 'X');
    const before = String(r);
    el.normalize();
    const after = String(r);
    el.replaceChildren();
    return [before, after, r.collapsed, r.startContainer === el, r.startOffset];
  `, ['bcXd', 'bcXd', true, true, 0]));

test('a failed replacement leaves the tree intact and innerHTML queues one change', () =>
  check(`
    const el = document.createElement('main');
    el.innerHTML = '<b>old</b>';
    const mo = new MutationObserver(() => {});
    mo.observe(el, { childList: true });
    const failure = error(() => el.replaceChild(document.doctype, el.firstChild));
    el.innerHTML = '<i></i><em></em>';
    const records = mo.takeRecords();
    const other = document.createElement('aside');
    return [failure, records.length, records[0].removedNodes[0].textContent, records[0].addedNodes.length,
      el.compareDocumentPosition(other) !== other.compareDocumentPosition(el)];
  `, ['HierarchyRequestError', 1, 'old', 2, true]));

test('an observer follows a detached subtree until delivery and merges old-value requests', () =>
  check(`
    const parent = document.createElement('div');
    const child = parent.appendChild(document.createElement('span'));
    const observer = new MutationObserver(() => {});
    child.id = 'initial';
    observer.observe(parent, { subtree: true, attributeOldValue: true });
    observer.observe(child, { attributes: true });
    child.remove();
    child.id = 'next';
    const records = observer.takeRecords();
    return [records.length, records[0].oldValue];
  `, [1, 'initial']));

test('controlled inputs keep the caret on repeat writes and adjust for replacements', () =>
  check(`
    const input = document.createElement('input');
    input.value = 'notes';
    input.setSelectionRange(2, 4, 'backward');
    input.value = 'notes';
    const direction = input.selectionDirection;
    input.setRangeText('abc', 0, 1);
    const selected = input.value.slice(input.selectionStart, input.selectionEnd);
    input.type = 'checkbox';
    return [direction, selected, input.value, error(() => input.selectionStart = 1)];
  `, ['backward', 'te', 'abcotes', 'InvalidStateError']));

test('custom elements receive both documents after adoption, including attribute ownership', () =>
  check(`
    const log = [];
    const doc = document.implementation.createHTMLDocument();
    customElements.define('note-item', class extends HTMLElement {
      adoptedCallback(a, b) { log.push(a === document, b === doc, this.attributes[0].ownerDocument === b); }
    });
    const el = document.createElement('note-item');
    el.id = 'a';
    const internals = el.attachInternals();
    internals.ariaLabel = 'note';
    doc.body.appendChild(el);
    return [...log, internals.ariaLabel, el.ariaLabel, error(() => customElements.define('bad name-x', class {}))];
  `, [true, true, true, 'note', null, 'SyntaxError']));

test('abort marks dependent signals and removes bound listeners before notifying', () =>
  check(`
    const ctl = new AbortController();
    const log = [];
    ctl.signal.onabort = () => { log.push(dependent.aborted); document.dispatchEvent(new Event('cleanup')); };
    const dependent = AbortSignal.any([ctl.signal]);
    dependent.onabort = () => log.push(dependent.reason);
    document.addEventListener('cleanup', () => log.push('late'), {signal: ctl.signal});
    ctl.abort('done');
    document.addEventListener('wheel', e => e.preventDefault());
    return [...log, document.dispatchEvent(new Event('wheel', {cancelable:true})),
      error(() => document.dispatchEvent(document.createEvent('Event')))];
  `, [true, 'done', true, 'InvalidStateError']));

test('streaming decoders strip only the initial BOM and short encodes never split a scalar', () =>
  check(`
    const encoder = new TextEncoder(), decoder = new TextDecoder();
    const result = encoder.encodeInto('é🌱', new Uint8Array(5));
    const bom = new Uint8Array([239, 187, 191]);
    return [result.read, result.written, decoder.decode(bom, {stream: true}), decoder.decode(bom) === '\\uFEFF'];
  `, [1, 2, '', true]));

test('complex relative selectors stay anchored to the subject of :has()', () =>
  check(`
    const group = document.createElement('div');
    group.innerHTML = '<article><section><h2></h2></section></article><aside><i></i></aside><footer></footer>';
    const card = group.firstChild;
    return [card.matches(':has(> section :heading(2))'), card.matches(':has(> h2)'),
      card.matches(':has(+ aside i)'), card.matches(':has(+ aside + footer)'), card.matches(':has(div h2)')];
  `, [true, false, true, true, false]));

test('manual slot reassignment removes the previous assignment and respects closed roots', () =>
  check(`
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'closed', slotAssignment: 'manual' });
    root.innerHTML = '<slot></slot><slot></slot>';
    const child = host.appendChild(document.createElement('p'));
    root.firstChild.assign(child);
    root.lastChild.assign(child, child);
    return [root.firstChild.assignedNodes().length, root.lastChild.assignedNodes().length, child.assignedSlot];
  `, [0, 1, null]));

test('only opted-in HTML parsing attaches and serializes declarative shadow trees', () =>
  check(`
    const host = document.createElement('div');
    const markup = '<template shadowrootmode="open" shadowrootclonable shadowrootserializable><b>shadow</b></template>';
    host.innerHTML = markup;
    const inert = host.shadowRoot === null;
    host.setHTMLUnsafe('<section>' + markup + '</section>');
    const section = host.firstChild;
    const clone = section.cloneNode(true);
    return [inert, clone.shadowRoot.textContent, section.innerHTML, section.getHTML({serializableShadowRoots:true}).includes('<b>shadow</b>'),
      error(() => document.createElement('input').attachShadow({mode: 'open'}))];
  `, [true, 'shadow', '', true, 'NotSupportedError']));

test('detached fragments upgrade custom controls and inherit heading offsets', () =>
  check(`
    customElements.define('form-note', class extends HTMLElement { static formAssociated = true; });
    const container = document.createElement('div');
    container.headingOffset = 1;
    container.innerHTML = '<form><form-note></form-note><h2>Details</h2></form>';
    const control = container.querySelector('form-note');
    const title = container.querySelector('h2');
    const matches = title.matches(':heading(3)');
    title.headingReset = true;
    return [control.attachInternals().form === container.firstChild, matches, title.matches(':heading(2)')];
  `, [true, true, true]));

test('stream sources may supply data on a later task without being polled continuously', () =>
  check(`
    let calls = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (++calls > 1) throw Error('repeated pull');
        setTimeout(() => { controller.enqueue('data'); controller.close(); }, 1);
      }
    }, { highWaterMark: 0 });
    const reader = stream.getReader();
    const first = await reader.read();
    return [first.value, (await reader.read()).done, calls];
  `, ['data', true, 1]));
