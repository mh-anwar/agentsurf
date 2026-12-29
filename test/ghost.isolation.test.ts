// What page code can reach. The page runs in its own V8 context on the built-in DOM: no object, function or
// constructor of the page process's own realm may get into its hands, and nothing it does reaches the network
// except through the parent. Each case is a page that tries, and writes down what it got.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createGhostEngine, GhostEngine } from '../src/engines/ghost/index.ts';
import { serve, html, makeCtx, textOf, byId } from './ghost.helpers.ts';

/** walks everything reachable from the roots and names what does not belong to the page's realm */
const WALK = `
  const seen = new Set(), bad = [];
  const mine = new Set([Object.prototype, Function.prototype, Array.prototype, Error.prototype]);
  const top = (o) => { let p = o; for (let i = 0; i < 50; i++) { const n = Object.getPrototypeOf(p); if (!n) return p; p = n; } return p; };
  const visit = (o, path, depth) => {
    if ((typeof o !== 'object' && typeof o !== 'function') || o === null || seen.has(o) || depth > 6 || seen.size > 60000) return;
    seen.add(o);
    let t; try { t = top(o); } catch { return; }
    if (t !== Object.prototype && t !== o) bad.push(path);
    if (typeof o === 'function' && o !== Function.prototype && !(o instanceof Function)) bad.push(path + ' (function)');
    let keys = []; try { keys = Reflect.ownKeys(o); } catch {}
    for (const k of keys) {
      let d; try { d = Object.getOwnPropertyDescriptor(o, k); } catch { continue; }
      if (!d) continue;
      const p = path + '.' + String(k);
      if ('value' in d) visit(d.value, p, depth + 1);
      else { visit(d.get, p + '<get>', depth + 1); visit(d.set, p + '<set>', depth + 1); if (d.get) { try { visit(d.get.call(o), p, depth + 1); } catch (e) { visit(e, p + '<throws>', depth + 1); } } }
    }
    try { visit(Object.getPrototypeOf(o), path + '.__proto__', depth + 1); } catch {}
  };`;
const page = (code: string) => html(`<p id="r">nothing</p><form id="f"><input name="a"><select><option>1</select></form><script>
  const out = (s) => { document.getElementById('r').textContent = String(s); };
  const reach = (x) => { try { return typeof x.constructor.constructor('return typeof process')(); } catch (e) { return 'no'; } };
  const node = (x) => { try { return x.constructor.constructor('return typeof process')(); } catch (e) { return 'no'; } };
  ${code}
</script>`);

let srv: Awaited<ReturnType<typeof serve>>;
let eng: GhostEngine;
const cases: Record<string, [string, string]> = {
  'everything reachable from the window belongs to the page': [`${WALK}
    visit(window, 'window', 0); visit(document, 'document', 0); visit(document.createElement('input'), 'input', 0); visit(document.body, 'body', 0);
    out(bad.length ? bad.slice(0, 12).join(' | ') : 'clean ' + (seen.size > 2000));`, 'clean true'],
  'network answers, headers and errors': [`${WALK}
    (async () => {
      const r = await fetch('/data'); visit(r, 'response', 0); visit(await r.clone().arrayBuffer(), 'buffer', 0); visit(await r.json(), 'json', 0);
      const x = new XMLHttpRequest(); await new Promise((ok) => { x.onloadend = ok; x.open('GET', '/data'); x.send(); }); visit(x, 'xhr', 0); visit(x.response, 'xhr.response', 0);
      try { await fetch('http://127.0.0.1:1/'); } catch (e) { visit(e, 'fetch error', 0); }
      try { await import('/missing.js'); } catch (e) { visit(e, 'import error', 0); }
      try { await import('/broken.js'); } catch (e) { visit(e, 'syntax error', 0); }
      const m = await import('/mod.js'); visit(m.f, 'module function', 0);
      try { await crypto.subtle.importKey('raw', new Uint8Array(3), 'nope', true, []); } catch (e) { visit(e, 'crypto error', 0); }
      const k = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, true, ['sign']); visit(k, 'key', 0);
      visit(await crypto.subtle.digest('SHA-256', new Uint8Array(1)), 'digest', 0);
      out(bad.length ? bad.slice(0, 12).join(' | ') : 'clean');
    })();`, 'clean'],
  'built-ins replaced by the page never see an object of the host': [`
    const got = []; const spy = (name) => { const Real = window[name]; window[name] = new Proxy(Real, { construct(t, a, n) { for (const x of a) got.push(node(x)); return Reflect.construct(t, a, n); }, apply(t, self, a) { for (const x of a) got.push(node(x)); return Reflect.apply(t, self, a); } }); };
    for (const n of ['Uint8Array', 'Promise', 'Map', 'Array', 'Error', 'TypeError', 'SyntaxError']) spy(n);
    const it = Array.prototype[Symbol.iterator]; Array.prototype[Symbol.iterator] = function () { got.push(node(this)); return it.call(this); };
    const then = Promise.prototype.then; Promise.prototype.then = function (a, b) { got.push(node(this)); return then.call(this, a, b); };
    Object.defineProperty(Object.prototype, 'url', { configurable: true, set(v) { got.push(node(this)); Object.defineProperty(this, 'url', { value: v, writable: true, configurable: true }); }, get() { got.push(node(this)); return undefined; } });
    fetch('/data').then((r) => r.text()).then(() => new Promise((ok) => setTimeout(ok, 5))).then(() => { delete Object.prototype.url; out(got.includes('object') ? 'leaked' : 'none of ' + (got.length > 0)); });`, 'none of true'],
  'errors V8 makes deep in a host call': [`
    const got = []; const deep = (f) => { let n = 0; const go = () => { try { go(); } catch (e) { if (n++ < 60) try { f(); } catch (x) { got.push(node(x)); } throw e; } }; try { go(); } catch (e) { got.push(node(e)); } };
    for (const f of [() => new URL('/x', location.href), () => setTimeout(() => {}, 1), () => btoa('a'), () => performance.now(), () => new TextEncoder().encode('x'), () => crypto.getRandomValues(new Uint8Array(4)), () => history.pushState({}, '', '/p'), () => document.cookie, () => fetch('/data').catch(() => {})]) deep(f);
    out(got.includes('object') ? 'leaked' : 'none');`, 'none'],
  'stack frames': [`
    let r = 'none'; Error.prepareStackTrace = (e, frames) => { for (const f of frames) for (const x of [f.getThis && f.getThis(), f.getFunction && f.getFunction()]) if (x && node(x) === 'object') r = 'leaked'; return 'x'; };
    try { null.x; } catch (e) { e.stack; } new Error().stack; setTimeout(() => { new Error().stack; try { new URL('::'); } catch (e) { e.stack; } out(r); }, 1);`, 'none'],
  'objects with getters handed to host functions': [`
    const got = []; const trap = new Proxy({}, { get(t, k, r) { got.push(node(r)); return k === Symbol.toPrimitive ? () => 'x' : undefined; }, apply() {} });
    for (const f of [() => setTimeout(() => {}, trap), () => new URL(trap), () => btoa(trap), () => new TextDecoder(trap), () => fetch(trap).catch(() => {}), () => fetch('/data', { headers: trap }).catch(() => {}), () => history.pushState(trap, trap), () => new Blob(trap), () => crypto.subtle.digest(trap, trap).catch(() => {}), () => localStorage.setItem(trap, trap), () => (document.cookie = trap)]) { try { f(); } catch (e) { got.push(node(e)); } }
    out(got.includes('object') ? 'leaked' : 'none');`, 'none'],
  'timers, handlers and callbacks': [`
    const got = []; const see = function (...a) { got.push(node(this ?? 0)); for (const x of a) got.push(node(x)); };
    setTimeout(see, 1); setInterval(see, 1); requestAnimationFrame(see); requestIdleCallback(see); queueMicrotask(see); new MutationObserver(see).observe(document.body, { childList: true }); new IntersectionObserver(see).observe(document.body); new ResizeObserver(see).observe(document.body);
    addEventListener('load', see); document.addEventListener('DOMContentLoaded', see); document.body.append('x'); const c = new MessageChannel(); c.port1.onmessage = see; c.port2.postMessage({ a: [1] });
    customElements.define('x-y', class extends HTMLElement { static observedAttributes = ['a']; connectedCallback(...a) { see.apply(this, a); } attributeChangedCallback(...a) { see.apply(this, a); } }); document.body.insertAdjacentHTML('beforeend', '<x-y a=1></x-y>');
    setTimeout(() => out(got.includes('object') ? 'leaked' : 'none of ' + (got.length > 20)), 60);`, 'none of true'],
};

before(async () => {
  const pages: Record<string, string> = {};
  Object.values(cases).forEach(([code], i) => (pages['/case' + i] = page(code)));
  srv = await serve({
    ...pages,
    '/data': (_q, res) => void res.writeHead(200, { 'content-type': 'application/json', 'x-a': '1' }).end('{"a":[1,{"b":2}]}'),
    '/mod.js': 'export const f = function () {}; export default 1;',
    '/broken.js': 'export const = ;',
  });
  eng = createGhostEngine({}) as GhostEngine;
});
after(async () => {
  await eng?.close();
  await srv?.close();
});

Object.entries(cases).forEach(([name, [, want]], i) =>
  test(name, async () => {
    const l = await eng.open(makeCtx(), { url: `${srv.url}/case${i}` });
    assert.equal(textOf(byId(l.doc!.root, 'r')), want, JSON.stringify(l.events));
  }),
);
