// XPath 1.0. Like the other DOM installers, this runs entirely in the page realm.
// Compile to closures on first use. Only the expression text is cached: prefix bindings
// belong to XPathExpression, and the tree and positions belong to a single evaluation.
export function installXPath(win: any, _host: any, K: any): void {
  type Context = { node: any; pos: number; size: number; ns: Map<string, string>; html: boolean };
  type Expr = (c: Context) => any;
  const { expose, err, S } = K;
  const text = (n: any) => n?.nodeType === 3 || n?.nodeType === 4;
  // Adjacent Text and CDATA nodes form a single XPath text node.
  const firstText = (n: any) => {
    while (text(n[S.prev])) n = n[S.prev];
    return n;
  };
  const nodes = (v: any): any[] => {
    if (!Array.isArray(v)) throw new TypeError('Expected XPath node-set');
    return v;
  };
  const bool = (v: any) => Array.isArray(v) ? v.length !== 0 : !!v;
  const str = (v: any): string => {
    if (Array.isArray(v)) {
      const n = v[0];
      if (text(n)) {
        let value = '';
        for (let p = firstText(n); text(p); p = p[S.next]) value += p.data;
        return value;
      }
      return n?.nodeType === 9 ? n.documentElement?.textContent ?? '' : n?.textContent ?? '';
    }
    // XPath never uses exponential notation.
    const s = String(v);
    if (typeof v !== 'number' || !s.includes('e')) return s;
    const [whole, exp] = String(Math.abs(v)).split('e');
    const digits = whole.replace('.', '');
    const point = whole.split('.')[0].length + Number(exp);
    return (v < 0 ? '-' : '') + (point <= 0 ? '0.' + '0'.repeat(-point) + digits :
      point >= digits.length ? digits.padEnd(point, '0') : digits.slice(0, point) + '.' + digits.slice(point));
  };
  const num = (v: any): number => {
    if (typeof v === 'boolean' || typeof v === 'number') return +v;
    const s = str(v);
    return /^[ \t\r\n]*-?(?:\d+\.?\d*|\.\d+)[ \t\r\n]*$/.test(s) ? +s : NaN;
  };

  function compiler() {
    const cache = new Map<string, { run: Expr; prefixes: Set<string> }>();
    const xml = 'http://www.w3.org/XML/1998/namespace';
    const parent = (n: any) => n.nodeType === 2 || n.nodeType === 13 ? n.ownerElement : n[S.parent];
    const root = (n: any) => {
      while (parent(n)) n = parent(n);
      return n;
    };
    const walk = (top: any, visit: (n: any) => void) => {
      for (let n = top; n;) {
        if (n.nodeType !== 10) visit(n);
        if (n[S.first]) n = n[S.first];
        else {
          while (n !== top && !n[S.next]) n = parent(n);
          if (n === top) break;
          n = n[S.next];
        }
      }
    };
    // Namespace nodes have identity per element, including inherited bindings.
    const bindings = new WeakMap<object, Map<string, any>>();
    const namespaces = (el: any) => {
      let map = bindings.get(el);
      if (!map) bindings.set(el, map = new Map());
      const scope = new Map([['xml', xml]]);
      for (let n = el; n?.nodeType === 1; n = parent(n)) {
        for (const a of n[S.attrs]) {
          if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) {
            const key = a.name.slice(6);
            if (!scope.has(key)) scope.set(key, a.v);
          }
        }
        if (n.namespaceURI && !scope.has(n.prefix || '')) scope.set(n.prefix || '', n.namespaceURI);
      }
      const out = [];
      for (const [prefix, uri] of scope) if (uri) {
        let item = map.get(prefix);
        if (item?.nodeValue !== uri) {
          item = Object.freeze({ nodeType: 13, nodeName: '#namespace', ownerElement: el, ownerDocument: el.ownerDocument,
            localName: prefix, prefix, namespaceURI: uri, nodeValue: uri, textContent: uri });
          map.set(prefix, item);
        }
        out.push(item);
      }
      return out;
    };
    // Merge overlapping paths in one tree pass. Attributes follow their owner,
    // before its children. A single axis already has a known traversal order.
    const ordered = (list: any[]) => {
      if (list.length < 2) return list;
      const wanted = new Set(list), out: any[] = [];
      walk(root(list[0]), n => {
        if (wanted.has(n)) out.push(n);
        if (n.nodeType !== 1) return;
        bindings.get(n)?.forEach(a => { if (wanted.has(a)) out.push(a); });
        for (const a of n[S.attrs]) if (a.node && wanted.has(a.node)) out.push(a.node);
      });
      return out;
    };
    const axes = 'ancestor ancestor-or-self attribute child descendant descendant-or-self following following-sibling namespace parent preceding preceding-sibling self'.split(' ');
    const axis = (n: any, name: string, add: (x: any) => void) => {
      switch (name) {
        case 'self': return add(n);
        case 'parent': if (parent(n)) add(parent(n)); return;
        case 'ancestor': case 'ancestor-or-self':
          for (let p = name === 'ancestor' ? parent(n) : n; p; p = parent(p)) add(p);
          return;
        case 'child':
          for (let p = n[S.first]; p; p = p[S.next]) if (p.nodeType !== 10) add(p);
          return;
        case 'descendant': case 'descendant-or-self':
          return walk(n, p => { if (p !== n || name !== 'descendant') add(p); });
        case 'attribute':
          if (n.nodeType === 1) for (const a of n[S.attrs]) {
            if (a.name !== 'xmlns' && !a.name.startsWith('xmlns:')) add(K.attrNode(n, a));
          }
          return;
        case 'namespace': if (n.nodeType === 1) namespaces(n).forEach(add); return;
        case 'following-sibling': case 'preceding-sibling': {
          const dir = name === 'following-sibling' ? S.next : S.prev;
          for (let p = n[dir]; p; p = p[dir]) if (p.nodeType !== 10) add(p);
          return;
        }
        case 'following':
          if (n.nodeType === 2 || n.nodeType === 13) {
            n = parent(n);
            for (let p = n[S.first]; p; p = p[S.next]) walk(p, add);
          }
          for (; n; n = parent(n)) for (let p = n[S.next]; p; p = p[S.next]) walk(p, add);
          return;
        case 'preceding': {
          const before: any[] = [];
          const skip = new Set();
          for (let p = parent(n); p; p = parent(p)) skip.add(p);
          let passed = false;
          walk(root(n), p => {
            if (p === (n.nodeType === 2 || n.nodeType === 13 ? parent(n) : n)) passed = true;
            if (!passed && !skip.has(p)) before.push(p);
          });
          before.reverse().forEach(add);
        }
      }
    };

    const compare = (op: string, a: any, b: any): boolean => {
      const eq = op === '=' || op === '!=';
      if (eq && (typeof a === 'boolean' || typeof b === 'boolean')) return (bool(a) === bool(b)) === (op === '=');
      // Both = and != are existential for node-sets.
      if (Array.isArray(a)) return a.some(n => compare(op, str([n]), b));
      if (Array.isArray(b)) return b.some(n => compare(op, a, str([n])));
      if (eq) return (typeof a === 'number' || typeof b === 'number' ? num(a) === num(b) : a === b) === (op === '=');
      return op === '<' ? num(a) < num(b) : op === '>' ? num(a) > num(b) : op === '<=' ? num(a) <= num(b) : num(a) >= num(b);
    };
    const binary = (op: string, left: Expr, right: Expr): Expr => c => {
      const a = left(c);
      if (op === 'or') return bool(a) || bool(right(c));
      if (op === 'and') return bool(a) && bool(right(c));
      const b = right(c);
      switch (op) {
        case '|': return ordered(nodes(a).concat(nodes(b)));
        case '+': return num(a) + num(b);
        case '-': return num(a) - num(b);
        case '*': return num(a) * num(b);
        case 'div': return num(a) / num(b);
        case 'mod': return num(a) % num(b);
        default: return compare(op, a, b);
      }
    };
    const functions: Record<string, [number, number, (c: Context, args: any[]) => any]> = {
      last: [0, 0, c => c.size],
      position: [0, 0, c => c.pos],
      count: [1, 1, (_, [a]) => nodes(a).length],
      id: [1, 1, (c, [a]) => {
        const ids = new Set((Array.isArray(a) ? a.map(n => str([n])).join(' ') : str(a)).split(/[ \t\r\n]+/));
        ids.delete('');
        const result: any[] = [];
        walk(root(c.node), n => { if (n.nodeType === 1 && ids.has(n.getAttribute('id'))) result.push(n); });
        return result;
      }],
      'local-name': [0, 1, (c, [a = [c.node]]) => {
        const n = nodes(a)[0];
        return n?.localName ?? n?.target ?? '';
      }],
      name: [0, 1, (c, [a = [c.node]]) => {
        const n = nodes(a)[0];
        if (n?.nodeType === 2) return n.name;
        if (n?.nodeType === 1 && n.prefix) return n.prefix + ':' + n.localName;
        return n?.localName ?? n?.target ?? '';
      }],
      'namespace-uri': [0, 1, (c, [a = [c.node]]) => {
        const n = nodes(a)[0];
        return n?.nodeType === 13 ? '' : n?.namespaceURI ?? '';
      }],
      string: [0, 1, (c, [a = [c.node]]) => str(a)],
      concat: [2, Infinity, (_, args) => args.map(str).join('')],
      'starts-with': [2, 2, (_, [a,b]) => str(a).startsWith(str(b))],
      contains: [2, 2, (_, [a,b]) => str(a).includes(str(b))],
      'substring-before': [2, 2, (_, [a,b]) => str(a).slice(0, Math.max(0, str(a).indexOf(str(b))))],
      'substring-after': [2, 2, (_, [a,b]) => {
        const i = str(a).indexOf(str(b));
        return i < 0 ? '' : str(a).slice(i + str(b).length);
      }],
      substring: [2, 3, (_, [a,b,d]) => {
        const start = Math.round(num(b)), end = d === undefined ? Infinity : start + Math.round(num(d));
        return [...str(a)].filter((_, i) => i + 1 >= start && i + 1 < end).join('');
      }],
      'string-length': [0, 1, (c, [a = [c.node]]) => [...str(a)].length],
      'normalize-space': [0, 1, (c, [a = [c.node]]) => str(a).replace(/[ \t\r\n]+/g, ' ').replace(/^ | $/g, '')],
      translate: [3, 3, (_, [a,b,d]) => {
        const from = [...str(b)], to = [...str(d)];
        return [...str(a)].map(ch => {
          const i = from.indexOf(ch);
          return i < 0 ? ch : to[i] ?? '';
        }).join('');
      }],
      boolean: [1, 1, (_, [a]) => bool(a)],
      not: [1, 1, (_, [a]) => !bool(a)],
      true: [0, 0, () => true],
      false: [0, 0, () => false],
      lang: [1, 1, (c, [a]) => {
        const lang = str(a).toLowerCase();
        for (let n = c.node; n; n = parent(n)) if (n.nodeType === 1) {
          const value = n.getAttributeNS(xml, 'lang') ?? n.getAttribute('xml:lang') ?? (c.html ? n.getAttribute('lang') : null);
          if (value !== null) return value.toLowerCase() === lang || value.toLowerCase().startsWith(lang + '-');
        }
        return false;
      }],
      number: [0, 1, (c, [a = [c.node]]) => num(a)],
      sum: [1, 1, (_, [a]) => nodes(a).reduce((sum, n) => sum + num([n]), 0)],
      floor: [1, 1, (_, [a]) => Math.floor(num(a))],
      ceiling: [1, 1, (_, [a]) => Math.ceil(num(a))],
      round: [1, 1, (_, [a]) => Math.round(num(a))],
    };

    const precedence = ['', 'or', 'and', '= !=', '< <= > >=', '+ -', '* div mod', '', '|'].map(s => s.split(' '));
    const tests = ['node', 'text', 'comment', 'processing-instruction'];
    return (source: string) => {
      const cached = cache.get(source);
      if (cached) return cached;
      const fail = (): never => { throw err('SyntaxError', 'Invalid XPath expression'); };
      const prefixes = new Set<string>();
      const tokens: string[] = [];
      const lexer = /[ \t\r\n]+|\/\/|::|\.\.|[!<>]=|"[^"]*"|'[^']*'|(?:\d+\.?\d*|\.\d+)|[\p{L}_][\p{L}\p{M}\p{N}_.\xB7-]*(?::(?:[\p{L}_][\p{L}\p{M}\p{N}_.\xB7-]*|\*))?|[.()[\],@/*=<>|+-]/uy;
      while (lexer.lastIndex < source.length) {
        const t = lexer.exec(source)?.[0] ?? fail();
        if (!/^[ \t\r\n]/.test(t)) tokens.push(t);
      }
      let index = 0;
      const peek = () => tokens[index] ?? '';
      const take = (t: string) => {
        if (peek() !== t) return false;
        index++;
        return true;
      };
      const need = (t: string) => { if (!take(t)) fail(); };
      const isName = (t: string) => /^[\p{L}_]/u.test(t);
      const literal = (t: string) => /^['"]/.test(t);
      const predicates = () => {
        const filters: Expr[] = [];
        while (take('[')) {
          filters.push(expr());
          need(']');
        }
        return (list: any[], c: Context) => {
          for (const filter of filters) list = list.filter((node, i) => {
            const result = filter({ ...c, node, pos: i + 1, size: list.length });
            return typeof result === 'number' ? result === i + 1 : bool(result);
          });
          return list;
        };
      };
      const step = (base: Expr, deep: boolean): Expr => {
        let name = 'child';
        let matches: (n: any, c: Context) => boolean = () => true;
        const short = peek() === '.' || peek() === '..';
        if (short) name = tokens[index++] === '.' ? 'self' : 'parent';
        else {
          if (take('@')) name = 'attribute';
          else if (tokens[index + 1] === '::') {
            name = tokens[index];
            index += 2;
            if (!axes.includes(name)) fail();
          }
          const test = peek();
          if (test !== '*' && !isName(test)) fail();
          index++;
          if (take('(')) {
            if (!tests.includes(test)) fail();
            const target = test === 'processing-instruction' && literal(peek()) ? tokens[index++].slice(1, -1) : undefined;
            need(')');
            matches = n => test === 'node' || (test === 'text' ? n.nodeType === 3 || n.nodeType === 4 :
              test === 'comment' ? n.nodeType === 8 : n.nodeType === 7 && (target === undefined || n.target === target));
          } else {
            const kind = name === 'attribute' ? 2 : name === 'namespace' ? 13 : 1;
            const [prefix, local] = test.includes(':') ? test.split(':') : ['', test];
            if (prefix) prefixes.add(prefix);
            const lower = local.toLowerCase();
            matches = (n, c) => {
              if (n.nodeType !== kind) return false;
              if (test === '*') return true;
              const uri = kind === 13 ? null : n.namespaceURI;
              if (prefix ? uri !== c.ns.get(prefix) : uri && !(c.html && uri === K.HTML)) return false;
              return local === '*' || (c.html ? n.localName.toLowerCase() === lower : n.localName === local);
            };
          }
        }
        const filter = short ? null : predicates();
        const reverse = name.startsWith('ancestor') || name.startsWith('preceding');
        return c => {
          const input = nodes(base(c));
          const out: any[] = [];
          let groups = 0;
          // A // step is descendant-or-self::node()/step. Apply predicates per
          // parent before merging, so //li[1] differs from (//li)[1].
          const apply = (n: any) => {
            const found: any[] = [];
            axis(n, name, x => { if ((!text(x) || !text(x[S.prev])) && matches(x, c)) found.push(x); });
            if (!found.length) return;
            const selected = filter ? filter(found, c) : found;
            if (selected.length) groups++;
            if (reverse) selected.reverse();
            for (const x of selected) out.push(x);
          };
          for (const n of input) {
            if (deep) walk(n, apply);
            else apply(n);
          }
          return groups > 1 ? ordered(out) : out;
        };
      };
      function path(): Expr {
        const t = peek();
        const isCall = isName(t) && tokens[index + 1] === '(' && !tests.includes(t);
        let run: Expr;
        if (t === '(' || isCall || literal(t) || /^(?:\d|\.\d)/.test(t)) {
          index++;
          if (t === '(') {
            run = expr();
            need(')');
          } else if (isCall) {
            if (!Object.hasOwn(functions, t)) fail();
            const [min, max, fn] = functions[t];
            need('(');
            const args: Expr[] = [];
            if (!take(')')) {
              do { args.push(expr()); } while (take(','));
              need(')');
            }
            if (args.length < min || args.length > max) fail();
            run = c => fn(c, args.map(arg => arg(c)));
          } else {
            const value = literal(t) ? t.slice(1, -1) : +t;
            run = () => value;
          }
          if (peek() === '[') {
            const base = run, filter = predicates();
            run = c => filter(nodes(base(c)), c);
          }
        } else if (t === '/' || t === '//') {
          index++;
          run = c => [root(c.node)];
          if (t === '//' || isName(peek()) || ['.', '..', '@', '*'].includes(peek())) run = step(run, t === '//');
        } else run = step(c => [c.node], false);
        while (peek() === '/' || peek() === '//') run = step(run, tokens[index++] === '//');
        return run;
      }
      function expr(min = 1): Expr {
        let left: Expr;
        if (take('-')) {
          const operand = expr(7);
          left = c => -num(operand(c));
        } else left = path();
        while (peek()) {
          const op = peek(), level = precedence.findIndex(ops => ops.includes(op));
          if (level < min) break;
          index++;
          left = binary(op, left, expr(level + 1));
        }
        return left;
      }
      const compiled = { run: expr(), prefixes };
      if (peek()) fail();
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      cache.set(source, compiled);
      return compiled;
    };
  }

  let compile: ReturnType<typeof compiler> | undefined;
  class XPathResult {
    #type: number;
    #value: any;
    #index = 0;
    #version = K.ver;
    constructor(token: any, value: any, type: number) {
      if (token !== K.TOKEN) throw new TypeError('Illegal constructor');
      if (type === 0) type = typeof value === 'number' ? 1 : typeof value === 'string' ? 2 : typeof value === 'boolean' ? 3 : 4;
      if (!Number.isInteger(type) || type < 1 || type > 9) throw new TypeError('Invalid XPath result type');
      this.#type = type;
      this.#value = type === 1 ? num(value) : type === 2 ? str(value) : type === 3 ? bool(value) : nodes(value);
    }
    #read(a: number, b = a) {
      if (this.#type !== a && this.#type !== b) throw new TypeError('Wrong XPath result type');
      return this.#value;
    }
    get resultType() { return this.#type; }
    get numberValue() { return this.#read(1); }
    get stringValue() { return this.#read(2); }
    get booleanValue() { return this.#read(3); }
    get singleNodeValue() { return this.#read(8, 9)[0] ?? null; }
    get snapshotLength() { return this.#read(6, 7).length; }
    snapshotItem(index: number) { return this.#read(6, 7)[index >>> 0] ?? null; }
    get invalidIteratorState() { return (this.#type === 4 || this.#type === 5) && this.#version !== K.ver; }
    iterateNext() {
      if (this.invalidIteratorState) throw err('InvalidStateError', 'Document changed during iteration');
      return this.#read(4, 5)[this.#index++] ?? null;
    }
  }
  'ANY_TYPE NUMBER_TYPE STRING_TYPE BOOLEAN_TYPE UNORDERED_NODE_ITERATOR_TYPE ORDERED_NODE_ITERATOR_TYPE UNORDERED_NODE_SNAPSHOT_TYPE ORDERED_NODE_SNAPSHOT_TYPE ANY_UNORDERED_NODE_TYPE FIRST_ORDERED_NODE_TYPE'.split(' ').forEach((key, value) => {
    for (const obj of [XPathResult, XPathResult.prototype]) Object.defineProperty(obj, key, { value, enumerable: true });
  });
  class XPathExpression {
    #run: Expr;
    #ns = new Map<string, string>();
    constructor(token: any, source: string, resolver: any) {
      if (token !== K.TOKEN) throw new TypeError('Illegal constructor');
      const { run, prefixes } = (compile ??= compiler())(String(source));
      this.#run = run;
      for (const prefix of prefixes) {
        const uri = prefix === 'xml' ? 'http://www.w3.org/XML/1998/namespace' :
          typeof resolver === 'function' ? resolver(prefix) : resolver?.lookupNamespaceURI(prefix);
        if (!uri) throw err('NamespaceError', 'Unresolved XPath prefix ' + prefix);
        this.#ns.set(prefix, String(uri));
      }
    }
    evaluate(node: any, type = 0, _result?: any) {
      if (!node || ![1,2,3,4,7,8,9,11,13].includes(node.nodeType)) throw err('NotSupportedError', 'Invalid XPath context');
      if (text(node)) node = firstText(node);
      const html = (node.ownerDocument ?? node).contentType === 'text/html';
      return new XPathResult(K.TOKEN, this.#run({ node, pos: 1, size: 1, html, ns: this.#ns }), Number(type));
    }
  }
  class XPathEvaluator {
    createExpression(source: string, resolver: any = null) {
      return new XPathExpression(K.TOKEN, source, resolver);
    }
    createNSResolver(node: any) { return node; }
    evaluate(source: string, node: any, resolver: any = null, type = 0, result?: any) {
      return new XPathExpression(K.TOKEN, source, resolver).evaluate(node, type, result);
    }
  }
  expose('XPathEvaluator', XPathEvaluator);
  expose('XPathExpression', XPathExpression);
  expose('XPathResult', XPathResult);
  for (const name of ['createExpression', 'createNSResolver', 'evaluate']) {
    Object.defineProperty(win.Document.prototype, name, Object.getOwnPropertyDescriptor(XPathEvaluator.prototype, name)!);
  }
}
