// The node tree of the built-in DOM: Node, Element, Text, Attr, Document, fragments and shadow
// roots, live collections and mutation observers. See events.ts for the rules of this directory.

export function installNodes(win: any, host: any, K: any): void {
  const { S, TOKEN, expose, named, err } = K;
  const P = S.parent;
  const FIRST = S.first;
  const LAST = S.last;
  const NEXT = S.next;
  const PREV = S.prev;
  const DOC = S.doc; // the owner document
  const ON = S.on; // is it connected?
  const TAG = S.tag;
  const NS = S.ns;
  const PRE = S.pre;
  const AT = S.attrs;
  const SH = S.shadow;
  const HOST = S.host;
  const DATA = S.data;
  const OBS = S.obs;
  const LISTS = S.lists;
  const ST = S.state;
  const HTML = (K.HTML = 'http://www.w3.org/1999/xhtml');
  const SVG = (K.SVG = 'http://www.w3.org/2000/svg');
  const XLINK = 'http://www.w3.org/1999/xlink';
  const XMLNS = 'http://www.w3.org/2000/xmlns/';
  const { defineProperty } = Object;
  /** bumped by every change to a tree or an attribute: what is cached against it is still right while it stands */
  K.ver = 1;
  K.bases = 1;

  // ───────────── live lists ─────────────
  const isIndex = (k: any): boolean => typeof k === 'string' && k.length < 10 && /^(0|[1-9]\d*)$/.test(k);
  /** a list object over an array that `read` keeps current; index reads go through a proxy */
  const live = (C: any, read: () => any[], byName?: (l: any[], k: string) => any): any => {
    const t = Object.create(C.prototype);
    t[LISTS] = read;
    return new Proxy(t, {
      get(o: any, k: any) {
        if (typeof k === 'string') {
          if (k === 'length') return read().length;
          const c = k.charCodeAt(0);
          if (c >= 48 && c <= 57 && isIndex(k)) return read()[+k];
          if (byName && !(k in o)) return byName(read(), k);
        }
        return k === LISTS ? read : o[k];
      },
      has(o: any, k: any) {
        return isIndex(k) ? +k < read().length : k in o || !!(byName && typeof k === 'string' && byName(read(), k));
      },
      ownKeys(o: any) {
        return [...read().keys()].map(String).concat(Reflect.ownKeys(o).filter((k) => typeof k === 'string') as string[]);
      },
      getOwnPropertyDescriptor(o: any, k: any) {
        if (isIndex(k)) return +k < read().length ? { value: read()[+k], enumerable: true, configurable: true, writable: false } : undefined;
        return k === LISTS ? undefined : Reflect.getOwnPropertyDescriptor(o, k);
      },
      set(o: any, k: any, v: any) {
        if (!isIndex(k)) o[k] = v;
        return true;
      },
    });
  };
  K.live = live;
  const arr = (l: any): any[] => l[LISTS]();
  const lists = (C: any) => {
    C.prototype[Symbol.iterator] = function () {
      return arr(this)[Symbol.iterator]();
    };
    C.prototype.item = function (i: any) {
      return arr(this)[i >>> 0] || null;
    };
  };
  class NodeList {
    get length() {
      return arr(this).length;
    }
    forEach(fn: any, self?: any) {
      const l = arr(this);
      for (let i = 0; i < l.length; i++) fn.call(self, l[i], i, this);
    }
    keys() {
      return arr(this).keys();
    }
    values() {
      return arr(this).values();
    }
    entries() {
      return arr(this).entries();
    }
  }
  lists(expose('NodeList', NodeList));
  class HTMLCollection {
    get length() {
      return arr(this).length;
    }
    namedItem(k: any) {
      return byName(arr(this), String(k)) || null;
    }
  }
  lists(expose('HTMLCollection', HTMLCollection));
  const byName = (l: any[], k: string) => (k ? l.find((e) => e.getAttribute('id') === k) || l.find((e) => e.getAttribute('name') === k) : undefined);
  K.byName = byName;
  /** a list that does not change (querySelectorAll): plain index properties, no proxy */
  K.fixed = (l: any[]): any => {
    const t = Object.create(NodeList.prototype);
    for (let i = 0; i < l.length; i++) t[i] = l[i];
    defineProperty(t, LISTS, { value: () => l });
    return t;
  };
  /** a collection computed from the tree, again only after the tree has changed */
  const computed = (C: any, find: () => any[], name?: (l: any[], k: string) => any): any => {
    let at = 0;
    let l: any[] = [];
    return live(C, () => {
      if (at !== K.ver) {
        l = find();
        at = K.ver;
      }
      return l;
    }, name);
  };
  K.collection = (find: () => any[], C?: any) => computed(C || HTMLCollection, find, byName);

  // ───────────── mutation observers ─────────────
  let watching = 0;
  const waiting = new Set<any>();
  const slots = new Set<any>();
  K.signalSlot = (slot: any) => {
    slots.add(slot);
    schedule(null);
  };
  let armed = false;
  let observerId = 0;
  const schedule = (o: any) => {
    if (o) waiting.add(o);
    if (armed) return;
    armed = true;
    Promise.resolve().then(flush);
  };
  // A subtree remains observed after detachment until the notification checkpoint.
  const forget = (o: any, source?: any) => {
    const list = o[ST].transient;
    for (const x of list) {
      if (source && x.source !== source) continue;
      const l = x.node[OBS];
      l.splice(l.indexOf(x), 1);
      if (!l.length) x.node[OBS] = null;
      list.delete(x);
    }
  };
  const detached = (node: any) => {
    for (let n = node[P]; n; n = n[P]) {
      if (!n[OBS]) continue;
      for (const reg of n[OBS]) {
        if (!reg.opt.subtree) continue;
        const { o, opt } = reg;
        const x = { o, opt, node, source: reg.source || reg };
        (node[OBS] ||= []).push(x);
        o[ST].transient.add(x);
        schedule(o);
      }
    }
  };
  const flush = () => {
    armed = false;
    const all = [...waiting].sort((a, b) => a[ST].id - b[ST].id);
    waiting.clear();
    const pendingSlots = [...slots];
    slots.clear();
    for (const slot of pendingSlots) K.stateOf(slot).was = K.assigned(slot);
    for (const o of all) {
      forget(o);
      const q = o[ST].queue;
      if (!q.length) continue;
      o[ST].queue = [];
      try {
        o[ST].cb.call(o, q, o);
      } catch (e) {
        K.report(e);
      }
    }
    for (const slot of pendingSlots) K.fire(slot, 'slotchange', { bubbles: true });
  };
  const queueRecord = (node: any, type: string, extra: any) => {
    let told: Map<any, any> | null = null;
    for (let n = node; n; n = n[P]) {
      const l = n[OBS];
      if (!l) continue;
      for (const { o, opt } of l) {
        if ((n !== node && !opt.subtree) || !opt[type]) continue;
        if (type === 'attributes' && opt.attributeFilter && !opt.attributeFilter.includes(extra.attributeName)) continue;
        const old = type === 'attributes' ? opt.attributeOldValue : type === 'characterData' ? opt.characterDataOldValue : false;
        if (told?.has(o)) {
          if (old) told.get(o).oldValue = extra.oldValue;
          continue;
        }
        const rec = Object.create(MutationRecord.prototype);
        (told ||= new Map()).set(o, rec);
        Object.assign(rec, { type, target: node, addedNodes: EMPTY, removedNodes: EMPTY, previousSibling: null, nextSibling: null, attributeName: null, attributeNamespace: null, ...extra, oldValue: old ? extra.oldValue : null });
        o[ST].queue.push(rec);
        schedule(o);
      }
    }
  };
  class MutationRecord {}
  expose('MutationRecord', MutationRecord);
  class MutationObserver {
    constructor(cb: any) {
      if (typeof cb !== 'function') throw new TypeError("Failed to construct 'MutationObserver': parameter 1 is not of type 'Function'.");
      (this as any)[ST] = { cb, id: ++observerId, queue: [], nodes: new Set(), transient: new Set() };
    }
    observe(node: any, o: any) {
      if (!node || node.nodeType === undefined) throw new TypeError("Failed to execute 'observe' on 'MutationObserver': parameter 1 is not of type 'Node'.");
      const opt = { ...o };
      if (opt.attributes === undefined && (opt.attributeOldValue !== undefined || opt.attributeFilter)) opt.attributes = true;
      if (opt.characterData === undefined && opt.characterDataOldValue !== undefined) opt.characterData = true;
      if (!opt.childList && !opt.attributes && !opt.characterData) throw new TypeError("Failed to execute 'observe' on 'MutationObserver': The options object must set at least one of 'attributes', 'characterData', or 'childList' to true.");
      if ((!opt.attributes && (opt.attributeOldValue || opt.attributeFilter)) || (!opt.characterData && opt.characterDataOldValue))
        throw new TypeError('Conflicting mutation observer options.');
      if (opt.attributeFilter) opt.attributeFilter = Array.from(opt.attributeFilter, String);
      const l = node[OBS] || (node[OBS] = []);
      const had = l.find((x: any) => x.o === this && !x.source);
      if (had) {
        forget(this, had);
        had.opt = opt;
      } else {
        l.push({ o: this, opt });
        watching++;
      }
      (this as any)[ST].nodes.add(node);
    }
    disconnect() {
      const st = (this as any)[ST];
      forget(this);
      for (const n of st.nodes) {
        const i = n[OBS].findIndex((x: any) => x.o === this);
        if (i >= 0) {
          n[OBS].splice(i, 1);
          watching--;
        }
        if (!n[OBS].length) n[OBS] = null;
      }
      st.nodes.clear();
      st.queue = [];
    }
    takeRecords() {
      const q = (this as any)[ST].queue;
      (this as any)[ST].queue = [];
      return q;
    }
  }
  expose('MutationObserver', MutationObserver);
  defineProperty(win, 'WebKitMutationObserver', { value: MutationObserver, configurable: true, writable: true });

  // ───────────── the tree itself ─────────────
  const link = (parent: any, node: any, ref: any) => {
    node[P] = parent;
    node[NEXT] = ref;
    const prev = ref ? ref[PREV] : parent[LAST];
    node[PREV] = prev;
    if (prev) prev[NEXT] = node;
    else parent[FIRST] = node;
    if (ref) ref[PREV] = node;
    else parent[LAST] = node;
    parent[S.kids] = null;
  };
  const unlink = (node: any) => {
    const parent = node[P];
    if (node[PREV]) node[PREV][NEXT] = node[NEXT];
    else parent[FIRST] = node[NEXT];
    if (node[NEXT]) node[NEXT][PREV] = node[PREV];
    else parent[LAST] = node[PREV];
    node[P] = node[NEXT] = node[PREV] = null;
    parent[S.kids] = null;
  };
  /** the node after `n` in document order inside `top` */
  const after = (n: any, top: any): any => {
    if (n[FIRST]) return n[FIRST];
    while (n && n !== top) {
      if (n[NEXT]) return n[NEXT];
      n = n[P];
    }
    return null;
  };
  K.after = after;
  const kidsOf = (n: any): any[] => {
    let l = n[S.kids];
    if (!l) {
      l = [];
      for (let c = n[FIRST]; c; c = c[NEXT]) l.push(c);
      n[S.kids] = l;
    }
    return l;
  };
  K.kidsOf = kidsOf;
  /** every node of a subtree, shadow trees included */
  const everyNode = (top: any, fn: (n: any) => void) => {
    for (let n = top; n; n = after(n, top)) {
      fn(n);
      if (n[SH]) everyNode(n[SH], fn);
    }
  };
  K.everyNode = everyNode;
  /** elements to tell once they are in, or out of, the document: by tag (script, link…) and custom elements */
  const inserted: Record<string, (el: any) => void> = (K.inserted = {});
  const removed: Record<string, (el: any) => void> = (K.removed = {});
  const addId = (n: any, id: string) => {
    const m = n[DOC][ST].ids;
    const l = m.get(id);
    if (l) l.push(n);
    else m.set(id, [n]);
  };
  const dropId = (n: any, id: string) => {
    const m = n[DOC][ST].ids;
    const l = m.get(id);
    if (!l) return;
    const i = l.indexOf(n);
    if (i >= 0) l.splice(i, 1);
    if (!l.length) m.delete(id);
  };
  const connect = (top: any) => {
    let tell: any[] | null = null;
    everyNode(top, (n) => {
      n[ON] = true;
      if (n.nodeType !== 1) return;
      const id = attrOf(n, 'id');
      if (id) addId(n, id);
      if (inserted[n[TAG]] || n[S.def] || (K.waitingFor && K.waitingFor(n))) (tell ||= []).push(n);
    });
    return tell;
  };
  const tellIn = (tell: any[] | null) => {
    if (!tell) return;
    for (const n of tell) {
      if (!n[ON]) continue;
      if (inserted[n[TAG]]) inserted[n[TAG]](n);
      if (K.connected) K.connected(n);
    }
  };
  const disconnect = (top: any) => {
    let tell: any[] | null = null;
    everyNode(top, (n) => {
      n[ON] = false;
      if (n.nodeType !== 1) return;
      const id = attrOf(n, 'id');
      if (id) dropId(n, id);
      if (removed[n[TAG]] || n[S.def]) (tell ||= []).push(n);
    });
    if (tell)
      for (const n of tell as any[]) {
        if (removed[n[TAG]]) removed[n[TAG]](n);
        if (n[S.def] && K.disconnected) K.disconnected(n);
      }
  };
  const adopt = (node: any, doc: any) => {
    if (node[DOC] === doc) return;
    const previous = node[DOC];
    const callbacks: any[] = [];
    everyNode(node, (n) => {
      n[DOC] = doc;
      if (n[AT]) for (const a of n[AT]) if (a.node) a.node[DOC] = doc;
      if (n[S.def]?.cb.adoptedCallback) callbacks.push(n);
    });
    return () => {
      for (const n of callbacks) K.adopted(n, previous, doc);
    };
  };
  /** the parser's way in: no checks, no records, nothing told twice */
  K.append = (parent: any, node: any, ref?: any) => {
    if (ref && K.ranges) K.ranges.insert(ref, 1);
    link(parent, node, ref || null);
    K.ver++;
    if (parent[ON]) tellIn(connect(node));
    if (parent[SH]) signalAssignment(node);
    if (K.shadows && node[TAG] === 'slot') K.checkSlots?.(parent);
    if (watching) queueRecord(parent, 'childList', { addedNodes: K.fixed([node]), previousSibling: node[PREV], nextSibling: node[NEXT] });
  };
  const signalAssignment = (node: any) => {
    const slot = K.slotOf(node);
    if (slot) K.signalSlot(slot);
  };
  const take = (node: any, quiet?: boolean) => {
    const parent = node[P];
    const prev = node[PREV];
    const next = node[NEXT];
    if (watching) detached(node);
    if (K.ranges) K.ranges.remove(node);
    if (K.iteratorRemoval) K.iteratorRemoval(node);
    if (parent[SH]) signalAssignment(node);
    if (K.shadows && (node[TAG] === 'slot' || parent[TAG] === 'slot')) K.slotRemoved?.(node, parent);
    unlink(node);
    if (K.shadows && node[TAG] === 'slot') K.checkSlots?.(parent);
    K.ver++;
    if (watching && !quiet) queueRecord(parent, 'childList', { removedNodes: K.fixed([node]), previousSibling: prev, nextSibling: next });
    if (node[ON]) {
      if (K.leaving) K.leaving(node, parent, next);
      disconnect(node);
    }
  };
  K.take = take;
  const PARENTS: Record<number, 1> = { 1: 1, 9: 1, 11: 1 };
  const contains = (a: any, b: any): boolean => {
    for (let n = b; n; n = n[P]) if (n === a) return true;
    return false;
  };
  K.contains = contains;
  const validate = (parent: any, node: any, ref: any, replacing = false) => {
    if (!node || node.nodeType === undefined || node === win) throw new TypeError('Expected a Node.');
    if (!PARENTS[parent.nodeType]) throw err('HierarchyRequestError', 'This node cannot have children.');
    if (node === parent || node[FIRST] || node[SH]) {
      for (let p = parent; p; p = p[P] || p[HOST]) if (p === node) throw err('HierarchyRequestError', 'The new child contains the parent.');
    }
    if (ref && ref[P] !== parent) throw err('NotFoundError', 'The reference is not a child of this node.');
    const t = node.nodeType;
    if (t === 2 || t === 9 || (t === 10 && parent.nodeType !== 9)) throw err('HierarchyRequestError', 'Invalid child type.');
    if (parent.nodeType !== 9) return;
    // Validate the prospective document before detaching anything.
    const children = kidsOf(parent).slice();
    children.splice(ref ? children.indexOf(ref) : children.length, replacing ? 1 : 0, ...(t === 11 ? kidsOf(node) : [node]));
    let element = false;
    let doctype = false;
    for (const child of children) {
      const type = child.nodeType;
      if (type === 3 || type === 4 || (type === 1 && element) || (type === 10 && (element || doctype)))
        throw err('HierarchyRequestError', 'Invalid document children.');
      if (type === 1) element = true;
      if (type === 10) doctype = true;
    }
  };
  const insert = (parent: any, node: any, ref: any, quiet = false): any => {
    validate(parent, node, ref);
    if (ref === node) ref = node[NEXT];
    const nodes = node.nodeType === 11 ? kidsOf(node).slice() : [node];
    if (!nodes.length) return node;
    if (node.nodeType === 11) {
      for (const n of nodes) {
        if (watching) detached(n);
        if (K.ranges) K.ranges.remove(n);
        if (K.iteratorRemoval) K.iteratorRemoval(n);
        unlink(n);
      }
      if (watching) queueRecord(node, 'childList', { removedNodes: K.fixed(nodes) });
    } else if (node[P]) take(node);
    const doc = parent.nodeType === 9 ? parent : parent[DOC];
    if (ref && K.ranges) K.ranges.insert(ref, nodes.length);
    const prev = ref ? ref[PREV] : parent[LAST];
    let adopted: (() => void)[] | undefined;
    for (const n of nodes) {
      if (n[DOC] !== doc) (adopted ||= []).push(adopt(n, doc)!);
      link(parent, n, ref);
      if (parent[SH]) signalAssignment(n);
    }
    K.ver++;
    if (watching && !quiet) queueRecord(parent, 'childList', { addedNodes: K.fixed(nodes), previousSibling: prev, nextSibling: ref });
    if (adopted) for (const notify of adopted) notify();
    if (parent[ON]) {
      let tell: any[] | null = null;
      for (const n of nodes) {
        const t = connect(n);
        if (t) tell = [...((tell as any[] | null) || []), ...t];
      }
      tellIn(tell);
    } else if (K.upgradeTree && node.nodeType === 11 && doc === win.document && node[ST]?.parsedFragment) {
      for (const n of nodes) K.upgradeTree(n);
    }
    if (K.childrenChanged) K.childrenChanged(parent);
    return node;
  };
  K.insert = insert;
  const clear = (parent: any, quiet = false) => {
    const l = kidsOf(parent).slice();
    for (const n of l) take(n, true);
    if (watching && !quiet && l.length) queueRecord(parent, 'childList', { removedNodes: K.fixed(l) });
    return l;
  };
  const added = (node: any) => !node ? EMPTY : K.fixed(node.nodeType === 11 ? kidsOf(node).slice() : [node]);
  const asNode = (args: any[], doc: any): any => {
    const one = (x: any) => (x && typeof x === 'object' && x.nodeType !== undefined ? x : doc.createTextNode(String(x)));
    if (args.length === 1) return one(args[0]);
    const f = doc.createDocumentFragment();
    for (const a of args) insert(f, one(a), null);
    return f;
  };
  /** replace what is in `parent` by `node` (or nothing), as one change */
  const refill = (parent: any, node: any) => {
    const incoming = watching ? added(node) : null;
    const old = clear(parent, true);
    if (old.length && parent[TAG] === 'textarea' && K.childrenChanged) K.childrenChanged(parent);
    if (node) insert(parent, node, null, true);
    else if (K.childrenChanged) K.childrenChanged(parent);
    if (incoming && (old.length || incoming.length)) queueRecord(parent, 'childList', { addedNodes: incoming, removedNodes: K.fixed(old) });
  };
  K.refill = refill;

  // ───────────── Node ─────────────
  const treeIds = new WeakMap<object, number>();
  let nextTree = 0;
  const treeId = (root: object) => {
    if (!treeIds.has(root)) treeIds.set(root, ++nextTree);
    return treeIds.get(root)!;
  };
  class Node extends win.EventTarget {
    constructor(tok?: any, doc?: any) {
      super();
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      const t = this as any;
      t[P] = t[FIRST] = t[LAST] = t[NEXT] = t[PREV] = t[S.kids] = t[OBS] = null;
      t[DOC] = doc;
      t[ON] = false;
    }
    get ownerDocument() {
      return (this as any)[DOC];
    }
    get parentNode() {
      return (this as any)[P];
    }
    get parentElement() {
      const p = (this as any)[P];
      return p && p.nodeType === 1 ? p : null;
    }
    get firstChild() {
      return (this as any)[FIRST];
    }
    get lastChild() {
      return (this as any)[LAST];
    }
    get nextSibling() {
      return (this as any)[NEXT];
    }
    get previousSibling() {
      return (this as any)[PREV];
    }
    get childNodes() {
      const t = this as any;
      const c = t[LISTS] || (t[LISTS] = {});
      return c.nodes || (c.nodes = live(NodeList, () => kidsOf(t)));
    }
    get isConnected() {
      return (this as any)[ON];
    }
    get baseURI() {
      return (this as any)[DOC].baseURI;
    }
    get nodeValue(): any {
      return null;
    }
    set nodeValue(_v: any) {}
    get textContent(): any {
      return textOf(this);
    }
    set textContent(v: any) {
      const s = v === null || v === undefined ? '' : String(v);
      const t = this as any;
      // one text child: the usual case of a counter or a label
      if (t[FIRST] && t[FIRST] === t[LAST] && t[FIRST].nodeType === 3 && s && !watching && !K.iteratorRemoval && !K.ranges && t[TAG] !== 'textarea' && t[TAG] !== 'script' && t[TAG] !== 'style') {
        const n = new Text(TOKEN, t[DOC]);
        n[DATA] = s;
        unlink(t[FIRST]);
        K.append(t, n);
        return;
      }
      refill(this, s ? (t[DOC] || t).createTextNode(s) : null);
    }
    hasChildNodes() {
      return !!(this as any)[FIRST];
    }
    getRootNode(o?: any) {
      let n: any = this;
      for (;;) {
        while (n[P]) n = n[P];
        if (o && o.composed && n[HOST]) n = n[HOST];
        else return n;
      }
    }
    contains(n: any) {
      return !!n && contains(this, n);
    }
    insertBefore(node: any, ref?: any) {
      return insert(this, node, ref || null);
    }
    appendChild(node: any) {
      return insert(this, node, null);
    }
    replaceChild(node: any, old: any) {
      if (!old) throw new TypeError('Expected a child node.');
      validate(this, node, old, true);
      const next = old[NEXT] === node ? node[NEXT] : old[NEXT];
      const prev = old[PREV];
      const incoming = watching ? added(node) : null;
      if (node[P]) take(node);
      if (node !== old) take(old, true);
      insert(this, node, next, true);
      if (incoming) queueRecord(this, 'childList', { addedNodes: incoming, removedNodes: node === old ? EMPTY : K.fixed([old]), previousSibling: prev, nextSibling: next });
      return old;
    }
    removeChild(node: any) {
      if (!node || node.nodeType === undefined) throw new TypeError("Failed to execute 'removeChild' on 'Node': parameter 1 is not of type 'Node'.");
      if (node[P] !== this) throw err('NotFoundError', 'The node to be removed is not a child of this node.');
      take(node);
      if (K.childrenChanged) K.childrenChanged(this);
      return node;
    }
    cloneNode(deep?: any) {
      return clone(this, !!deep, this.nodeType === 9 ? null : (this as any)[DOC]);
    }
    isSameNode(n: any) {
      return n === this;
    }
    isEqualNode(n: any): boolean {
      if (!n || n.nodeType !== this.nodeType || n.nodeName !== this.nodeName || n.nodeValue !== this.nodeValue) return false;
      if (this.nodeType === 1) {
        const a = (this as any)[AT];
        const b = n[AT];
        if (a.length !== b.length || n[NS] !== (this as any)[NS]) return false;
        for (const x of a) if (!b.some((y: any) => y.name === x.name && y.v === x.v)) return false;
      }
      const a = kidsOf(this);
      const b = kidsOf(n);
      return a.length === b.length && a.every((x, i) => x.isEqualNode(b[i]));
    }
    compareDocumentPosition(other: any): number {
      if (other === this) return 0;
      const up = (n: any) => {
        const l = [n];
        while (n[P]) l.push((n = n[P]));
        return l.reverse();
      };
      const a = up(this);
      const b = up(other);
      if (a[0] !== b[0]) return 1 | 32 | (treeId(a[0]) < treeId(b[0]) ? 4 : 2);
      let i = 0;
      while (i < a.length && i < b.length && a[i] === b[i]) i++;
      if (i === a.length) return 16 | 4;
      if (i === b.length) return 8 | 2;
      for (let n = a[i][NEXT]; n; n = n[NEXT]) if (n === b[i]) return 4;
      return 2;
    }
    normalize() {
      for (let n = (this as any)[FIRST]; n; ) {
        const next = n[NEXT];
        if (n.nodeType === 3) {
          if (!n[DATA]) take(n);
          else if (n[PREV] && n[PREV].nodeType === 3) {
            n[PREV].appendData(n[DATA]);
            if (K.ranges) K.ranges.merge(n, n[PREV]);
            take(n);
          }
        } else n.normalize();
        n = next;
      }
    }
    lookupNamespaceURI(prefix: any) {
      const start = this.nodeType === 9 ? (this as any).documentElement : this.nodeType === 2 ? (this as any).ownerElement : this;
      for (let n: any = start; n; n = n[P]) if (n.nodeType === 1) {
        if (n[NS] && (n[PRE] || null) === (prefix || null)) return n[NS];
        const declaration = n.getAttributeNS(XMLNS, prefix || 'xmlns');
        if (declaration !== null) return declaration || null;
      }
      return null;
    }
    lookupPrefix() {
      return null;
    }
    isDefaultNamespace(ns: any) {
      return this.lookupNamespaceURI(null) === ns;
    }
  }
  const NODE = { ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, CDATA_SECTION_NODE: 4, ENTITY_REFERENCE_NODE: 5, ENTITY_NODE: 6, PROCESSING_INSTRUCTION_NODE: 7, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11, NOTATION_NODE: 12, DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32 };
  for (const [k, v] of Object.entries(NODE)) {
    defineProperty(Node, k, { value: v, enumerable: true });
    defineProperty(Node.prototype, k, { value: v, enumerable: true });
  }
  expose('Node', Node);
  const type = (C: any, nodeType: number, nodeName?: string) => {
    defineProperty(C.prototype, 'nodeType', { value: nodeType, enumerable: true, configurable: true });
    if (nodeName) defineProperty(C.prototype, 'nodeName', { value: nodeName, enumerable: true, configurable: true });
  };
  const textOf = (top: any): string => {
    const f = top[FIRST];
    if (f && f === top[LAST] && f.nodeType === 3) return f[DATA];
    let s = '';
    for (let n = f; n; n = after(n, top)) if (n.nodeType === 3 || n.nodeType === 4) s += n[DATA];
    return s;
  };
  K.textOf = textOf;

  // ───────────── text, comments ─────────────
  class CharacterData extends Node {
    get data() {
      return (this as any)[DATA];
    }
    set data(v: any) {
      this.#change(0, this.length, v === null ? '' : String(v));
    }
    #change(i: number, count: number, s: string) {
      const t = this as any;
      const old = t[DATA];
      t[DATA] = old.slice(0, i) + s + old.slice(i + count);
      if (K.ranges) K.ranges.data(t, i, count, s.length);
      K.ver++;
      if (watching) queueRecord(t, 'characterData', { oldValue: old });
      if (t[P] && K.childrenChanged) K.childrenChanged(t[P]);
    }
    get nodeValue() {
      return (this as any)[DATA];
    }
    set nodeValue(v: any) {
      this.data = v;
    }
    get textContent() {
      return (this as any)[DATA];
    }
    set textContent(v: any) {
      this.data = v;
    }
    get length() {
      return (this as any)[DATA].length;
    }
    appendData(s: any) {
      this.#change(this.length, 0, String(s));
    }
    substringData(o: any, n: any) {
      o >>>= 0;
      if (o > this.length) throw err('IndexSizeError', 'Invalid character offset.');
      return this.data.slice(o, o + (n >>> 0));
    }
    insertData(o: any, s: any) {
      this.replaceData(o, 0, s);
    }
    deleteData(o: any, n: any) {
      this.replaceData(o, n, '');
    }
    replaceData(o: any, n: any, s: any) {
      const d = this.data;
      o >>>= 0;
      if (o > d.length) throw err('IndexSizeError', 'The offset is greater than the node\'s length.');
      this.#change(o, Math.min(n >>> 0, d.length - o), String(s));
    }
  }
  expose('CharacterData', CharacterData);
  class Text extends CharacterData {
    constructor(a?: any, doc?: any) {
      super(TOKEN, a === TOKEN ? doc : win.document);
      (this as any)[DATA] = a === TOKEN || a === undefined ? '' : String(a);
    }
    get wholeText() {
      let n: any = this;
      while (n[PREV] && n[PREV].nodeType === 3) n = n[PREV];
      let s = '';
      for (; n && n.nodeType === 3; n = n[NEXT]) s += n[DATA];
      return s;
    }
    splitText(o: any) {
      const d = this.data;
      o >>>= 0;
      if (o > d.length) throw err('IndexSizeError', 'The offset is larger than the Text node\'s length.');
      const n = (this as any)[DOC].createTextNode(d.slice(o));
      if ((this as any)[P]) {
        insert((this as any)[P], n, (this as any)[NEXT]);
        if (K.ranges) K.ranges.split(this, o, n);
      }
      this.deleteData(o, d.length - o);
      return n;
    }
    get assignedSlot() {
      const p = (this as any)[P];
      return p?.[SH]?.[ST].mode === 'open' ? K.slotOf(this) : null;
    }
  }
  type(expose('Text', Text), 3, '#text');
  class Comment extends CharacterData {
    constructor(a?: any, doc?: any) {
      super(TOKEN, a === TOKEN ? doc : win.document);
      (this as any)[DATA] = a === TOKEN || a === undefined ? '' : String(a);
    }
  }
  type(expose('Comment', Comment), 8, '#comment');
  class CDATASection extends Text {}
  type(expose('CDATASection', CDATASection), 4, '#cdata-section');
  class ProcessingInstruction extends CharacterData {
    target = '';
    get nodeName() {
      return this.target;
    }
  }
  type(expose('ProcessingInstruction', ProcessingInstruction), 7);
  class DocumentType extends Node {
    name = 'html';
    publicId = '';
    systemId = '';
    get nodeName() {
      return this.name;
    }
  }
  type(expose('DocumentType', DocumentType), 10);

  // ───────────── attributes ─────────────
  // An attribute is a plain record { name, v, ns, local, pre, node }; the Attr node is made when a page asks for it.
  const attrOf = (el: any, name: string): string | null => {
    const l = el[AT];
    for (let i = 0; i < l.length; i++) if (l[i].name === name) return l[i].v;
    return null;
  };
  K.attrOf = attrOf;
  const recOf = (el: any, name: string) => el[AT].find((a: any) => a.name === name);
  const changed = (el: any, a: any, old: string | null, now: string | null) => {
    K.ver++;
    const name = a.name;
    if (el[ON] && name === 'id') {
      if (old) dropId(el, old);
      if (now) addId(el, now);
    }
    if (watching) queueRecord(el, 'attributes', { attributeName: a.local || name, attributeNamespace: a.ns, oldValue: old });
    if (el[ST] && el[ST].style && name === 'style' && !el[ST].writing) el[ST].style = null;
    if (el[ST] && el[ST].lists && el[ST].lists[name]) el[ST].lists[name].at = 0;
    if (name.charCodeAt(0) === 111 && name.charCodeAt(1) === 110 && el[NS] === HTML) K.setHandler(el, name.slice(2), now);
    if (K.attrChanged) K.attrChanged(el, name, old, now, a.ns);
  };
  const setAttr = (el: any, name: string, value: string, ns: string | null = null, pre: string | null = null, local = name) => {
    let a = recOf(el, name);
    if (a) {
      const old = a.v;
      a.v = value;
      changed(el, a, old, value);
      return;
    }
    if (el[AT].length >= 1024) throw new win.DOMException('element attribute budget exceeded', 'QuotaExceededError');
    a = { name, v: value, ns, pre, local, node: null };
    el[AT].push(a);
    el[ST] && (el[ST].map = null);
    changed(el, a, null, value);
  };
  K.setAttr = setAttr;
  const dropAttr = (el: any, a: any) => {
    const i = el[AT].indexOf(a);
    if (i < 0) return;
    el[AT].splice(i, 1);
    if (a.node) a.node[ST].el = null;
    el[ST] && (el[ST].map = null);
    changed(el, a, a.v, null);
  };
  class Attr extends Node {
    get name() {
      return (this as any)[ST].a.name;
    }
    get nodeName() {
      return this.name;
    }
    get localName() {
      return (this as any)[ST].a.local;
    }
    get prefix() {
      return (this as any)[ST].a.pre;
    }
    get namespaceURI() {
      return (this as any)[ST].a.ns;
    }
    get value() {
      return (this as any)[ST].a.v;
    }
    set value(v: any) {
      const { el, a } = (this as any)[ST];
      if (el) setAttr(el, a.name, String(v));
      else a.v = String(v);
    }
    get nodeValue() {
      return this.value;
    }
    set nodeValue(v: any) {
      this.value = v;
    }
    get textContent() {
      return this.value;
    }
    set textContent(v: any) {
      this.value = v;
    }
    get ownerElement() {
      return (this as any)[ST].el;
    }
    get specified() {
      return true;
    }
  }
  type(expose('Attr', Attr), 2);
  const attrNode = (el: any, a: any) => {
    if (!a) return null;
    if (!a.node) {
      a.node = new Attr(TOKEN, el[DOC]);
      a.node[ST] = { a, el };
    }
    return a.node;
  };
  K.attrNode = attrNode;
  class NamedNodeMap {
    get length() {
      return (this as any)[LISTS]().length;
    }
    item(i: any) {
      return (this as any)[LISTS]()[i >>> 0] || null;
    }
    getNamedItem(k: any) {
      return (this as any)[ST].getAttributeNode(k);
    }
    getNamedItemNS(ns: any, k: any) {
      return (this as any)[ST].getAttributeNodeNS(ns, k);
    }
    setNamedItem(a: any) {
      return (this as any)[ST].setAttributeNode(a);
    }
    removeNamedItem(k: any) {
      const a = (this as any)[ST].getAttributeNode(k);
      if (!a) throw err('NotFoundError', `No item with name '${k}' was found.`);
      (this as any)[ST].removeAttribute(k);
      return a;
    }
    [Symbol.iterator]() {
      return (this as any)[LISTS]()[Symbol.iterator]();
    }
  }
  expose('NamedNodeMap', NamedNodeMap);

  // ───────────── parents ─────────────
  const elements = (n: any): any[] => kidsOf(n).filter((c) => c.nodeType === 1);
  const parentNode: any = {
    get children() {
      const t = this as any;
      const c = t[LISTS] || (t[LISTS] = {});
      return c.children || (c.children = computed(HTMLCollection, () => elements(t), byName));
    },
    get childElementCount() {
      let n = 0;
      for (let c = (this as any)[FIRST]; c; c = c[NEXT]) if (c.nodeType === 1) n++;
      return n;
    },
    get firstElementChild() {
      for (let c = (this as any)[FIRST]; c; c = c[NEXT]) if (c.nodeType === 1) return c;
      return null;
    },
    get lastElementChild() {
      for (let c = (this as any)[LAST]; c; c = c[PREV]) if (c.nodeType === 1) return c;
      return null;
    },
    append(...a: any[]) {
      if (a.length) insert(this, asNode(a, this[DOC] || this), null);
    },
    prepend(...a: any[]) {
      if (a.length) insert(this, asNode(a, this[DOC] || this), this[FIRST]);
    },
    replaceChildren(...a: any[]) {
      refill(this, a.length ? asNode(a, this[DOC] || this) : null);
    },
    querySelector(s: any) {
      return K.select(String(s), this, true)[0] || null;
    },
    querySelectorAll(s: any) {
      return K.fixed(K.select(String(s), this, false));
    },
  };
  const finder: any = {
    getElementsByTagName(name: any) {
      name = String(name);
      const low = name.toLowerCase();
      const top = this;
      return cachedList(this, 'tag ' + name, () => {
        const out: any[] = [];
        for (let n = after(top, top); n; n = after(n, top)) if (n.nodeType === 1 && (name === '*' || n[TAG] === (n[NS] === HTML ? low : name) || (n[PRE] && n.nodeName.toLowerCase() === low))) out.push(n);
        return out;
      });
    },
    getElementsByTagNameNS(ns: any, name: any) {
      const top = this;
      return computed(HTMLCollection, () => {
        const out: any[] = [];
        for (let n = after(top, top); n; n = after(n, top)) if (n.nodeType === 1 && (ns === '*' || n[NS] === (ns || null)) && (name === '*' || n[TAG] === name)) out.push(n);
        return out;
      }, byName);
    },
    getElementsByClassName(names: any) {
      const want = String(names).split(/\s+/).filter(Boolean);
      const top = this;
      return cachedList(this, 'class ' + want.join(' '), () => {
        const out: any[] = [];
        if (want.length) for (let n = after(top, top); n; n = after(n, top)) if (n.nodeType === 1 && want.every((c) => hasClass(n, c))) out.push(n);
        return out;
      });
    },
  };
  const cachedList = (n: any, key: string, find: () => any[]) => {
    const c = n[LISTS] || (n[LISTS] = {});
    return c[key] || (c[key] = computed(HTMLCollection, find, byName));
  };
  const hasClass = (el: any, c: string): boolean => {
    const v = attrOf(el, 'class');
    if (!v) return false;
    for (let i = v.indexOf(c); i >= 0; i = v.indexOf(c, i + 1)) {
      const a = i === 0 ? 32 : v.charCodeAt(i - 1);
      const b = i + c.length === v.length ? 32 : v.charCodeAt(i + c.length);
      if ((a === 32 || (a >= 9 && a <= 13)) && (b === 32 || (b >= 9 && b <= 13))) return true;
    }
    return false;
  };
  K.hasClass = hasClass;
  const childNode: any = {
    remove() {
      if (this[P]) this[P].removeChild(this);
    },
    before(...a: any[]) {
      const p = this[P];
      if (!p) return;
      let prev = this[PREV];
      while (prev && a.includes(prev)) prev = prev[PREV];
      const n = asNode(a, this[DOC]);
      insert(p, n, prev ? prev[NEXT] : p[FIRST]);
    },
    after(...a: any[]) {
      const p = this[P];
      if (!p) return;
      let next = this[NEXT];
      while (next && a.includes(next)) next = next[NEXT];
      insert(p, asNode(a, this[DOC]), next);
    },
    replaceWith(...a: any[]) {
      const p = this[P];
      if (!p) return;
      let next = this[NEXT];
      while (next && a.includes(next)) next = next[NEXT];
      const n = asNode(a, this[DOC]);
      if (this[P] === p) Node.prototype.replaceChild.call(p, n, this);
      else insert(p, n, next);
    },
    get nextElementSibling() {
      for (let c = (this as any)[NEXT]; c; c = c[NEXT]) if (c.nodeType === 1) return c;
      return null;
    },
    get previousElementSibling() {
      for (let c = (this as any)[PREV]; c; c = c[PREV]) if (c.nodeType === 1) return c;
      return null;
    },
  };
  const mix = (C: any, ...from: any[]) => {
    for (const f of from)
      for (const k of Object.keys(Object.getOwnPropertyDescriptors(f))) {
        const d = Object.getOwnPropertyDescriptor(f, k)!;
        d.enumerable = false;
        defineProperty(C.prototype, k, d);
      }
  };
  K.mix = mix;
  mix(CharacterData, childNode);
  mix(DocumentType, childNode);

  // ───────────── DOMTokenList (classList, relList…) ─────────────
  class DOMTokenList {
    constructor(tok: any, el: any, name: string) {
      if (tok !== TOKEN) throw new TypeError('Illegal constructor');
      defineProperty(this, ST, { value: { el, name, src: null, l: [] } });
    }
    get length() {
      return tokens(this).length;
    }
    get value() {
      return attrOf((this as any)[ST].el, (this as any)[ST].name) || '';
    }
    set value(v: any) {
      setAttr((this as any)[ST].el, (this as any)[ST].name, String(v));
    }
    item(i: any) {
      return tokens(this)[i >>> 0] ?? null;
    }
    contains(c: any) {
      return tokens(this).includes(String(c));
    }
    add(...a: any[]) {
      const l = tokens(this).slice();
      for (const c of a) if (!l.includes(valid(c))) l.push(String(c));
      write(this, l);
    }
    remove(...a: any[]) {
      const drop = a.map(valid);
      write(this, tokens(this).filter((c) => !drop.includes(c)));
    }
    toggle(c: any, force?: any) {
      c = valid(c);
      const l = tokens(this);
      if (l.includes(c)) {
        if (force === true) return true;
        write(this, l.filter((x) => x !== c));
        return false;
      }
      if (force === false) return false;
      write(this, [...l, c]);
      return true;
    }
    replace(a: any, b: any) {
      const l = tokens(this);
      const i = l.indexOf(valid(a));
      if (i < 0) return false;
      const out = l.slice();
      out[i] = valid(b);
      write(this, [...new Set(out)]);
      return true;
    }
    supports() {
      return true;
    }
    forEach(fn: any, self?: any) {
      tokens(this).forEach((c, i) => fn.call(self, c, i, this));
    }
    toString() {
      return this.value;
    }
    keys() {
      return tokens(this).keys();
    }
    values() {
      return tokens(this).values();
    }
    entries() {
      return tokens(this).entries();
    }
    [Symbol.iterator]() {
      return tokens(this)[Symbol.iterator]();
    }
  }
  const valid = (c: any): string => {
    c = String(c);
    if (!c) throw err('SyntaxError', 'The token provided must not be empty.');
    if (/\s/.test(c)) throw err('InvalidCharacterError', `The token provided ('${c}') contains HTML space characters, which are not valid in tokens.`);
    return c;
  };
  const tokens = (t: any): string[] => {
    const st = t[ST];
    const v = attrOf(st.el, st.name);
    if (v !== st.src) {
      st.src = v;
      st.l = v ? [...new Set(v.split(/[\t\n\f\r ]+/).filter(Boolean))] : [];
      for (let i = 0; i in t || i < st.l.length; i++) {
        if (i < st.l.length) defineProperty(t, i, { value: st.l[i], configurable: true, enumerable: true });
        else delete t[i];
      }
    }
    return st.l;
  };
  const write = (t: any, l: string[]) => {
    const st = t[ST];
    if (!l.length && attrOf(st.el, st.name) === null) return;
    setAttr(st.el, st.name, l.join(' '));
  };
  expose('DOMTokenList', DOMTokenList);
  K.tokenList = (el: any, name: string) => {
    const c = el[LISTS] || (el[LISTS] = {});
    const l = c['tokens ' + name] || (c['tokens ' + name] = new DOMTokenList(TOKEN, el, name));
    tokens(l);
    return l;
  };

  // ───────────── Element ─────────────
  const NAME = /^[^\s"'<>/=\0]+$/;
  const lower = (el: any, k: any): string => (el[NS] === HTML ? String(k).toLowerCase() : String(k));
  K.canShadow = (el: any) => el[NS] === HTML && !el[S.def]?.noShadow &&
    (/^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(el[TAG]) || (el[TAG]?.includes('-') && (!K.validName || K.validName(el[TAG]))));
  class Element extends Node {
    constructor(tok?: any, doc?: any, tag?: any, ns?: any, pre?: any) {
      super(tok, doc);
      const t = this as any;
      t[TAG] = tag;
      t[NS] = ns;
      t[PRE] = pre || null;
      t[AT] = [];
      t[SH] = null;
      t[ST] = null;
      t[LISTS] = null;
      t[S.def] = null;
    }
    get tagName() {
      const t = this as any;
      const q = t[PRE] ? t[PRE] + ':' + t[TAG] : t[TAG];
      return t[NS] === HTML && !t[DOC][ST].xml ? upper(q) : q;
    }
    get nodeName() {
      return this.tagName;
    }
    get localName() {
      return (this as any)[TAG];
    }
    get namespaceURI() {
      return (this as any)[NS];
    }
    get prefix() {
      return (this as any)[PRE];
    }
    get id() {
      return attrOf(this, 'id') || '';
    }
    set id(v: any) {
      setAttr(this, 'id', String(v));
    }
    get className(): any {
      return attrOf(this, 'class') || '';
    }
    set className(v: any) {
      setAttr(this, 'class', String(v));
    }
    get classList() {
      return K.tokenList(this, 'class');
    }
    set classList(v: any) {
      setAttr(this, 'class', String(v));
    }
    get part() {
      return K.tokenList(this, 'part');
    }
    get slot() {
      return attrOf(this, 'slot') || '';
    }
    set slot(v: any) {
      setAttr(this, 'slot', String(v));
    }
    get attributes() {
      const t = this as any;
      const s = K.stateOf(t);
      if (s.map) return s.map;
      const l = () => t[AT].map((a: any) => attrNode(t, a));
      const m = Object.create(NamedNodeMap.prototype);
      defineProperty(m, LISTS, { value: l });
      defineProperty(m, ST, { value: t });
      const nodes = l();
      for (let i = 0; i < nodes.length; i++) {
        m[i] = nodes[i];
        if (!(nodes[i].name in m)) defineProperty(m, nodes[i].name, { value: nodes[i], configurable: true });
      }
      return (s.map = m);
    }
    getAttribute(k: any) {
      return attrOf(this, lower(this, k));
    }
    getAttributeNS(ns: any, k: any) {
      const a = (this as any)[AT].find((x: any) => x.local === k && (x.ns || null) === (ns || null));
      return a ? a.v : null;
    }
    getAttributeNames() {
      return (this as any)[AT].map((a: any) => a.name);
    }
    getAttributeNode(k: any) {
      return attrNode(this, recOf(this, lower(this, k)));
    }
    getAttributeNodeNS(ns: any, k: any) {
      return attrNode(this, (this as any)[AT].find((x: any) => x.local === k && (x.ns || null) === (ns || null)));
    }
    setAttributeNode(a: any) {
      const r = a[ST].a;
      const old = this.getAttributeNode(r.name);
      if (old === a) return a;
      if (old) (this as any).removeAttribute(r.name);
      setAttr(this, r.name, r.v, r.ns, r.pre, r.local);
      const now = recOf(this, r.name);
      now.node = a;
      a[ST] = { a: now, el: this };
      return old;
    }
    removeAttributeNode(a: any) {
      dropAttr(this, a[ST].a);
      return a;
    }
    setAttribute(k: any, v: any) {
      k = String(k);
      if (!NAME.test(k)) throw err('InvalidCharacterError', `Failed to execute 'setAttribute' on 'Element': '${k}' is not a valid attribute name.`);
      setAttr(this, lower(this, k), String(v));
    }
    setAttributeNS(ns: any, k: any, v: any) {
      k = String(k);
      const i = k.indexOf(':');
      const local = i < 0 ? k : k.slice(i + 1);
      const a = (this as any)[AT].find((x: any) => x.local === local && (x.ns || null) === (ns || null));
      setAttr(this, a ? a.name : k, String(v), ns || null, i < 0 ? null : k.slice(0, i), local);
    }
    removeAttribute(k: any) {
      const a = recOf(this, lower(this, k));
      if (a) dropAttr(this, a);
    }
    removeAttributeNS(ns: any, k: any) {
      const a = (this as any)[AT].find((x: any) => x.local === k && (x.ns || null) === (ns || null));
      if (a) dropAttr(this, a);
    }
    hasAttribute(k: any) {
      return attrOf(this, lower(this, k)) !== null;
    }
    hasAttributeNS(ns: any, k: any) {
      return this.getAttributeNS(ns, k) !== null;
    }
    hasAttributes() {
      return (this as any)[AT].length > 0;
    }
    toggleAttribute(k: any, force?: any) {
      const has = this.hasAttribute(k);
      if (has && force !== true) {
        this.removeAttribute(k);
        return false;
      }
      if (!has && force !== false) {
        this.setAttribute(k, '');
        return true;
      }
      return has;
    }
    matches(s: any) {
      return K.matches(this, String(s));
    }
    webkitMatchesSelector(s: any) {
      return K.matches(this, String(s));
    }
    closest(s: any) {
      s = String(s);
      for (let n: any = this; n && n.nodeType === 1; n = n[P]) if (K.matches(n, s)) return n;
      return null;
    }
    get innerHTML() {
      return K.serialize(K.contentOf(this));
    }
    set innerHTML(v: any) {
      refill(K.contentOf(this), K.fragment(v === null ? '' : String(v), this));
    }
    getHTML(options?: any) {
      return K.serialize(this, options);
    }
    setHTMLUnsafe(v: any) {
      refill(K.contentOf(this), K.fragment(String(v), this, true));
    }
    get outerHTML() {
      return K.serializeNode(this);
    }
    set outerHTML(v: any) {
      const p = (this as any)[P];
      if (!p) return;
      const f = K.fragment(String(v), p.nodeType === 1 ? p : (this as any)[DOC].createElement('body'));
      if (p.nodeType === 9) throw err('NoModificationAllowedError', 'Cannot replace a document element.');
      Node.prototype.replaceChild.call(p, f, this);
    }
    insertAdjacentElement(where: any, el: any) {
      return adjacent(this, where, el) ? el : null;
    }
    insertAdjacentText(where: any, s: any) {
      adjacent(this, where, (this as any)[DOC].createTextNode(String(s)));
    }
    insertAdjacentHTML(where: any, s: any) {
      const w = String(where).toLowerCase();
      const ctx = w === 'beforebegin' || w === 'afterend' ? (this as any)[P] : this;
      if (!ctx) throw err('NoModificationAllowedError', 'The element has no parent.');
      adjacent(this, where, K.fragment(String(s), ctx.nodeType === 1 ? ctx : (this as any)[DOC].createElement('body')));
    }
    attachShadow(o: any) {
      const t = this as any;
      if (!o || (o.mode !== 'open' && o.mode !== 'closed')) throw new TypeError("Failed to execute 'attachShadow' on 'Element': required member mode is undefined.");
      if (!K.canShadow(t)) throw err('NotSupportedError', 'This element cannot host a shadow root.');
      if (o.slotAssignment !== undefined && !['named', 'manual'].includes(o.slotAssignment)) throw new TypeError('Invalid slot assignment mode.');
      if (t[SH]) {
        if (o.mode !== t[SH][ST].mode || !t[SH][ST].declared) throw err('NotSupportedError', 'Shadow root cannot be created on a host which already hosts a shadow tree.');
        t[SH][ST].declared = false;
        clear(t[SH]);
        return t[SH];
      }
      const r = new ShadowRoot(TOKEN, t[DOC]);
      r[HOST] = t;
      r[ST] = { mode: o.mode, clonable: !!o.clonable, serializable: !!o.serializable, delegatesFocus: !!o.delegatesFocus, slotAssignment: o.slotAssignment || 'named', declared: false, adopted: [] };
      r[ON] = t[ON];
      t[SH] = r;
      K.shadows = true;
      K.ver++;
      return r;
    }
    get shadowRoot() {
      const r = (this as any)[SH];
      return r && r[ST].mode === 'open' ? r : null;
    }
    get assignedSlot() {
      const p = (this as any)[P];
      return p?.[SH]?.[ST].mode === 'open' ? K.slotOf(this) : null;
    }
    setPointerCapture() {}
    releasePointerCapture() {}
    hasPointerCapture() {
      return false;
    }
    requestFullscreen() {
      return Promise.resolve();
    }
    requestPointerLock() {}
    get clientTop() {
      return 0;
    }
    get clientLeft() {
      return 0;
    }
    get scrollTop() {
      return K.stateOf(this).top || 0;
    }
    set scrollTop(v: any) {
      K.stateOf(this).top = Math.max(0, +v || 0);
    }
    get scrollLeft() {
      return K.stateOf(this).left || 0;
    }
    set scrollLeft(v: any) {
      K.stateOf(this).left = Math.max(0, +v || 0);
    }
  }
  /** what an element carries beyond the tree: made when first needed */
  K.stateOf = (el: any) => el[ST] || (el[ST] = {});
  const uppers = new Map<string, string>();
  const upper = (s: string) => {
    let u = uppers.get(s);
    if (!u) uppers.set(s, (u = s.toUpperCase()));
    return u;
  };
  const adjacent = (el: any, where: any, node: any): boolean => {
    const p = el[P];
    switch (String(where).toLowerCase()) {
      case 'beforebegin':
        if (!p) return false;
        insert(p, node, el);
        return true;
      case 'afterbegin':
        insert(el, node, el[FIRST]);
        return true;
      case 'beforeend':
        insert(el, node, null);
        return true;
      case 'afterend':
        if (!p) return false;
        insert(p, node, el[NEXT]);
        return true;
    }
    throw err('SyntaxError', `The value provided ('${where}') is not one of 'beforeBegin', 'afterBegin', 'beforeEnd', or 'afterEnd'.`);
  };
  type(expose('Element', Element), 1);
  mix(Element, parentNode, finder, childNode);
  K.aria = ('role ariaLabel ariaHidden ariaExpanded ariaChecked ariaSelected ariaDisabled ariaPressed ariaCurrent ariaModal ariaLive ariaBusy ariaHasPopup ariaValueNow ariaValueMin ariaValueMax ariaValueText ariaDescription ' +
    'ariaInvalid ariaLevel ariaMultiSelectable ariaOrientation ariaPlaceholder ariaPosInSet ariaReadOnly ariaRequired ariaRoleDescription ariaSetSize ariaSort ariaAtomic ariaAutoComplete ariaColCount ariaRowCount ' +
    'ariaBrailleLabel ariaBrailleRoleDescription ariaColIndex ariaColSpan ariaKeyShortcuts ariaMultiLine ariaRelevant ariaRowIndex ariaRowSpan ariaColIndexText ariaRowIndexText').split(' ');
  for (const k of K.aria) {
    const name = k === 'role' ? k : 'aria-' + k.slice(4).toLowerCase();
    defineProperty(Element.prototype, k, {
      configurable: true,
      enumerable: true,
      get(this: any) {
        return attrOf(this, name);
      },
      set(this: any, v: any) {
        if (v === null || v === undefined) this.removeAttribute(name);
        else setAttr(this, name, String(v));
      },
    });
  }

  // ───────────── fragments and shadow roots ─────────────
  class DocumentFragment extends Node {
    constructor(a?: any, doc?: any) {
      super(TOKEN, a === TOKEN ? doc : win.document);
      (this as any)[LISTS] = null;
    }
    getElementById(id: any) {
      id = String(id);
      for (let n = after(this, this); n; n = after(n, this)) if (n.nodeType === 1 && attrOf(n, 'id') === id) return n;
      return null;
    }
  }
  type(expose('DocumentFragment', DocumentFragment), 11, '#document-fragment');
  mix(DocumentFragment, parentNode);
  K.finder = finder;
  class ShadowRoot extends DocumentFragment {
    get host() {
      return (this as any)[HOST];
    }
    get mode() {
      return (this as any)[ST].mode;
    }
    get clonable() {
      return (this as any)[ST].clonable;
    }
    get serializable() {
      return (this as any)[ST].serializable;
    }
    get delegatesFocus() {
      return (this as any)[ST].delegatesFocus;
    }
    get slotAssignment() {
      return (this as any)[ST].slotAssignment;
    }
    get innerHTML() {
      return K.serialize(this);
    }
    set innerHTML(v: any) {
      refill(this, K.fragment(v === null ? '' : String(v), (this as any)[HOST]));
    }
    getHTML(options?: any) {
      return K.serialize(this, options);
    }
    setHTMLUnsafe(v: any) {
      refill(this, K.fragment(String(v), (this as any)[HOST], true));
    }
    get activeElement() {
      // the focused element as this tree sees it: itself, or the host around it in here
      for (let a = (this as any)[DOC][ST].active; a; ) {
        const r = a.getRootNode();
        if (r === this) return a;
        a = r[HOST];
      }
      return null;
    }
    get styleSheets() {
      return K.sheetList(this);
    }
    get adoptedStyleSheets() {
      return (this as any)[ST].adopted;
    }
    set adoptedStyleSheets(l: any) {
      (this as any)[ST].adopted = [...l];
      K.cssVer++;
      K.ver++;
    }
    elementFromPoint() {
      return null;
    }
  }
  expose('ShadowRoot', ShadowRoot);

  // ───────────── slots ─────────────
  /** the slot of the shadow tree that shows this child of a host */
  K.slotOf = (n: any): any => {
    const r = n[P] && n[P][SH];
    if (!r || (n.nodeType !== 1 && n.nodeType !== 3)) return null;
    if (r[ST].slotAssignment === 'manual') {
      const slot = n[ST]?.manualSlot;
      return slot && slot.getRootNode() === r ? slot : null;
    }
    const name = n.nodeType === 1 ? attrOf(n, 'slot') || '' : '';
    for (let s = after(r, r); s; s = after(s, r)) {
      if (s[TAG] !== 'slot') continue;
      if ((attrOf(s, 'name') || '') === name) return s;
    }
    return null;
  };
  K.assigned = (slot: any, flatten?: boolean): any[] => {
    const root = slot.getRootNode();
    const h = root[HOST];
    const l: any[] = h ? (root[ST].slotAssignment === 'manual' ? ((slot[ST] && slot[ST].manual) || []).filter((n: any) => n[P] === h) : kidsOf(h).filter((n) => K.slotOf(n) === slot)) : [];
    if (!flatten) return l;
    const from = l.length || !h ? l : kidsOf(slot).filter((n) => n.nodeType === 1 || n.nodeType === 3);
    return from.flatMap((n) => (n[TAG] === 'slot' && n.getRootNode()[HOST] ? K.assigned(n, true) : [n]));
  };

  // ───────────── cloning ─────────────
  const clone = (n: any, deep: boolean, doc: any): any => {
    let c: any;
    switch (n.nodeType) {
      case 1:
        c = K.create(doc, n[TAG], n[NS], n[PRE], true);
        c[AT] = n[AT].map((a: any) => ({ ...a, node: null }));
        for (const a of c[AT]) if (a.name.startsWith('on') && n[NS] === HTML) K.setHandler(c, a.name.slice(2), a.v);
        if (K.cloned) K.cloned(n, c, deep);
        if (n[SH]?.[ST].clonable) {
          const { mode, delegatesFocus, slotAssignment, serializable, declared } = n[SH][ST];
          const root = c.attachShadow({ mode, delegatesFocus, slotAssignment, serializable, clonable: true });
          root[ST].declared = declared;
          for (let k = n[SH][FIRST]; k; k = k[NEXT]) link(root, clone(k, deep, doc), null);
        }
        break;
      case 3:
      case 8:
      case 4:
        c = new n.constructor(TOKEN, doc);
        c[DATA] = n[DATA];
        break;
      case 11:
        c = new DocumentFragment(TOKEN, doc);
        break;
      case 10:
        c = new DocumentType(TOKEN, doc);
        Object.assign(c, { name: n.name, publicId: n.publicId, systemId: n.systemId });
        break;
      case 9:
        c = K.newDocument(n[ST].url, n[ST].xml);
        doc = c;
        break;
      case 2:
        c = new Attr(TOKEN, doc);
        c[ST] = { a: { ...n[ST].a, node: c }, el: null };
        return c;
      default:
        c = new ProcessingInstruction(TOKEN, doc);
        c.target = n.target;
        c[DATA] = n[DATA];
    }
    if (deep) for (let k = n[FIRST]; k; k = k[NEXT]) link(c, clone(k, true, doc), null);
    return c;
  };
  K.clone = clone;

  // ───────────── Document ─────────────
  class Document extends Node {
    constructor(tok?: any) {
      super(TOKEN, null);
      const t = this as any;
      t[LISTS] = null;
      t[ON] = true;
      t[ST] = { ids: new Map(), url: 'about:blank', xml: false, ready: 'complete', active: null, current: null, adopted: [], view: null, type: 'text/html' };
      if (tok !== TOKEN) t[ST].xml = true;
    }
    get nodeName() {
      return '#document';
    }
    get textContent() {
      return null;
    }
    set textContent(_v: any) {}
    get documentElement() {
      return parentGet(this, 'firstElementChild');
    }
    get doctype() {
      return kidsOf(this).find((n) => n.nodeType === 10) || null;
    }
    get head() {
      const h = this.documentElement;
      return h ? elements(h).find((n) => n[TAG] === 'head') || null : null;
    }
    get body() {
      const h = this.documentElement;
      return h ? elements(h).find((n) => n[TAG] === 'body' || n[TAG] === 'frameset') || null : null;
    }
    set body(b: any) {
      const old = this.body;
      if (old === b) return;
      if (old) old.replaceWith(b);
      else this.documentElement.appendChild(b);
    }
    get title() {
      const t = K.select('title', this, true)[0];
      return t ? textOf(t).replace(/[\t\n\f\r ]+/g, ' ').trim() : '';
    }
    set title(v: any) {
      let t = K.select('title', this, true)[0];
      if (!t) {
        if (!this.head) return;
        t = this.createElement('title');
        this.head.appendChild(t);
      }
      t.textContent = v;
    }
    get URL() {
      return (this as any)[ST].url;
    }
    get documentURI() {
      return (this as any)[ST].url;
    }
    get baseURI() {
      const st = (this as any)[ST];
      // looked up again only after a <base> came, went or changed (or the document's address did)
      if (st.baseAt !== K.bases || st.baseFor !== st.url) {
        const b = K.select('base[href]', this, true)[0];
        const url = st.url === 'about:blank' && this !== win.document ? win.document[ST].url : st.url;
        st.base = (b && host.url(attrOf(b, 'href') || '', url)?.split('\n')[0]) || url;
        st.baseAt = K.bases;
        st.baseFor = st.url;
      }
      return st.base;
    }
    get compatMode() {
      return ((this as any)[ST].quirks ?? !this.doctype) && !(this as any)[ST].xml ? 'BackCompat' : 'CSS1Compat';
    }
    get contentType() {
      return (this as any)[ST].type;
    }
    get characterSet() {
      return 'UTF-8';
    }
    get charset() {
      return 'UTF-8';
    }
    get inputEncoding() {
      return 'UTF-8';
    }
    get readyState() {
      return (this as any)[ST].ready;
    }
    get referrer() {
      return (this as any)[ST].referrer || '';
    }
    get lastModified() {
      return new win.Date().toLocaleString('en-US');
    }
    get domain() {
      return win.location ? win.location.hostname : '';
    }
    set domain(_v: any) {}
    get cookie() {
      return '';
    }
    set cookie(_v: any) {}
    get defaultView() {
      return (this as any)[ST].view;
    }
    get activeElement() {
      let a = (this as any)[ST].active;
      if (!a || !a[ON]) return this.body || this.documentElement;
      for (let r = a.getRootNode(); r[HOST]; r = a.getRootNode()) a = r[HOST];
      return a;
    }
    get currentScript() {
      return (this as any)[ST].current;
    }
    get hidden() {
      return false;
    }
    get visibilityState() {
      return 'visible';
    }
    get dir() {
      return this.documentElement ? attrOf(this.documentElement, 'dir') || '' : '';
    }
    set dir(v: any) {
      if (this.documentElement) setAttr(this.documentElement, 'dir', String(v));
    }
    get designMode() {
      return 'off';
    }
    set designMode(_v: any) {}
    get fullscreenElement() {
      return null;
    }
    get pointerLockElement() {
      return null;
    }
    get scrollingElement() {
      return this.documentElement;
    }
    get timeline() {
      return { currentTime: host.perf() };
    }
    get styleSheets() {
      return K.sheetList(this);
    }
    get adoptedStyleSheets() {
      return (this as any)[ST].adopted;
    }
    set adoptedStyleSheets(l: any) {
      (this as any)[ST].adopted = [...l];
      K.cssVer++;
      K.ver++;
    }
    get implementation() {
      return K.implementation(this);
    }
    hasFocus() {
      return true;
    }
    getElementById(id: any) {
      const l = (this as any)[ST].ids.get(String(id));
      if (!l) return null;
      // ids repeat on real pages (and inside shadow trees, which do not count): the first in the document wins
      let best: any = null;
      for (const n of l) {
        if (K.shadows && n.getRootNode() !== this) continue;
        if (!best || n.compareDocumentPosition(best) & 4) best = n;
      }
      return best;
    }
    getElementsByName(name: any) {
      name = String(name);
      return computed(NodeList, () => {
        const out: any[] = [];
        for (let n = after(this, this); n; n = after(n, this)) if (n.nodeType === 1 && attrOf(n, 'name') === name) out.push(n);
        return out;
      });
    }
    createElement(tag: any, o?: any) {
      tag = String(tag);
      if (!/^[A-Za-z_:\u0080-\uffff][^\s/>\0]*$/.test(tag)) throw err('InvalidCharacterError', `Failed to execute 'createElement' on 'Document': The tag name provided ('${tag}') is not a valid name.`);
      const xml = (this as any)[ST].xml;
      return K.create(this, xml ? tag : tag.toLowerCase(), HTML, null, false, o && typeof o === 'object' ? o.is : undefined);
    }
    createElementNS(ns: any, q: any, o?: any) {
      q = String(q);
      const i = q.indexOf(':');
      return K.create(this, i < 0 ? q : q.slice(i + 1), ns ? String(ns) : null, i < 0 ? null : q.slice(0, i), false, o && typeof o === 'object' ? o.is : undefined);
    }
    createTextNode(s: any) {
      const n: any = new Text(TOKEN, this);
      n[DATA] = String(s);
      return n;
    }
    createComment(s: any) {
      const n: any = new Comment(TOKEN, this);
      n[DATA] = String(s);
      return n;
    }
    createCDATASection(s: any) {
      const n: any = new CDATASection(TOKEN, this);
      n[DATA] = String(s);
      return n;
    }
    createProcessingInstruction(target: any, s: any) {
      const n: any = new ProcessingInstruction(TOKEN, this);
      n.target = String(target);
      n[DATA] = String(s);
      return n;
    }
    createDocumentFragment() {
      return new DocumentFragment(TOKEN, this);
    }
    createAttribute(k: any) {
      const n: any = new Attr(TOKEN, this);
      const name = String(k).toLowerCase();
      n[ST] = { a: { name, v: '', ns: null, pre: null, local: name, node: n }, el: null };
      return n;
    }
    createAttributeNS(ns: any, k: any) {
      const n: any = new Attr(TOKEN, this);
      const name = String(k);
      n[ST] = { a: { name, v: '', ns: ns || null, pre: name.includes(':') ? name.split(':')[0] : null, local: name.split(':').pop(), node: n }, el: null };
      return n;
    }
    createEvent(name: any) {
      const n = String(name).toLowerCase().replace(/s$/, '');
      const C: any = ({ event: 'Event', htmlevent: 'Event', svgevent: 'Event', uievent: 'UIEvent', mouseevent: 'MouseEvent', customevent: 'CustomEvent', keyboardevent: 'KeyboardEvent', messageevent: 'MessageEvent', focusevent: 'FocusEvent', compositionevent: 'CompositionEvent', touchevent: 'TouchEvent', hashchangeevent: 'HashChangeEvent', storageevent: 'StorageEvent', beforeunloadevent: 'BeforeUnloadEvent', dragevent: 'DragEvent' } as any)[n];
      if (!C) throw err('NotSupportedError', `The provided event type ('${name}') is invalid.`);
      const event = new win[C]('');
      event[S.ev].uninitialized = true;
      return event;
    }
    importNode(n: any, deep?: any) {
      return clone(n, deep === true || !!(deep && typeof deep === 'object' && !deep.selfOnly), this);
    }
    adoptNode(n: any) {
      if (!(n instanceof Node)) throw new TypeError('Expected a Node.');
      if (n.nodeType === 9) throw err('NotSupportedError', 'Cannot adopt a document.');
      if (n[HOST]) throw err('HierarchyRequestError', 'Cannot adopt a shadow root.');
      if (n[P]) n[P].removeChild(n);
      adopt(n, this)?.();
      return n;
    }
    open() {
      if (K.docOpen && this === win.document) K.docOpen();
      return this;
    }
    close() {
      if (K.docClose && this === win.document) K.docClose();
    }
    write(...a: any[]) {
      if (this === win.document) K.docWrite(a.join(''));
      else {
        refill(this, null);
        K.parseInto(this, a.join(''));
      }
    }
    writeln(...a: any[]) {
      this.write(a.join('') + '\n');
    }
    queryCommandSupported() {
      return false;
    }
    queryCommandEnabled() {
      return false;
    }
    queryCommandState() {
      return false;
    }
    exitFullscreen() {
      return Promise.resolve();
    }
    startViewTransition(fn: any) {
      if (fn && typeof fn === 'object') fn = fn.update;
      const done = Promise.resolve().then(() => (typeof fn === 'function' ? fn() : undefined));
      return { updateCallbackDone: done, ready: done.then(() => undefined), finished: done.then(() => undefined), skipTransition() {} };
    }
    hasStorageAccess() {
      return Promise.resolve(true);
    }
  }
  const parentGet = (n: any, k: string) => Object.getOwnPropertyDescriptor(parentNode, k)!.get!.call(n);
  type(expose('Document', Document), 9);
  mix(Document, parentNode, finder);
  for (const [k, tag] of [['forms', 'form'], ['images', 'img'], ['scripts', 'script'], ['links', 'a[href],area[href]'], ['anchors', 'a[name]'], ['embeds', 'embed']] as const)
    defineProperty(Document.prototype, k, {
      configurable: true,
      enumerable: true,
      get(this: any) {
        const c = this[LISTS] || (this[LISTS] = {});
        return c['doc ' + k] || (c['doc ' + k] = K.collection(() => K.select(tag, this, false)));
      },
    });
  defineProperty(Document.prototype, 'plugins', { get: Object.getOwnPropertyDescriptor(Document.prototype, 'embeds')!.get, configurable: true });
  class HTMLDocument extends Document {}
  expose('HTMLDocument', HTMLDocument);
  class XMLDocument extends Document {}
  expose('XMLDocument', XMLDocument);
  K.newDocument = (url?: string, xml?: boolean) => {
    const d: any = new (xml ? XMLDocument : HTMLDocument)(TOKEN);
    d[ST].url = url || 'about:blank';
    d[ST].xml = !!xml;
    if (xml) d[ST].type = 'application/xml';
    return d;
  };
  const EMPTY = K.fixed([]);
  void SVG;
  void XLINK;
  void XMLNS;
  void named;
}
