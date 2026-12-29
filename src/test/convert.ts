// `agentsurf test --from-playwright spec.ts`: a Playwright Test spec as an agentsurf test file.
//
//   test.describe / test / test.only / test.skip / test.fixme      one `## ` test each (describe titles joined by ' › ')
//   test.beforeEach / test.afterEach                               their steps put at the start / end of every test in scope
//   test.use({ baseURL, storageState, viewport, locale, ... })     `# base:`, `# profile:`, emulate(...), headers(...)
//   for (const x of [...]) test(...)                               `# each: x in a, b` (tuples and objects: one test per value)
//   page.goto / reload / goBack / setViewportSize / keyboard.press open(), reload(), back(), emulate(), press()
//   getByRole / getByLabel / getByTestId / getByText / getByPlaceholder / locator(css), chained scopes, filter({ hasText }),
//   first() / nth() / last()                                       targets: 'Name', role=, label=, testid=, css=, in=, nth=
//   .click / .fill / .check / .uncheck / .selectOption / .press / .setInputFiles / .hover
//   expect(locator).toBeVisible / toBeHidden / toHaveText / toContainText / toHaveValue / toBeChecked / toBeDisabled /
//   toBeEnabled / toHaveCount / toBeFocused / toBeEmpty / toHaveAttribute, expect(page).toHaveURL / toHaveTitle
//
// Anything else becomes `# TODO: <the statement as written>`, so nothing is dropped without a trace.
//
// The TypeScript compiler is not a runtime dependency, so this reads the spec with a small tokenizer and an
// expression parser that covers what test code is made of (calls, member chains, literals, templates, arrow
// functions, const, for…of). A statement it cannot read is a TODO line like any other.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

// ───────────────────────────── tokens ─────────────────────────────

interface Tok {
  k: 'id' | 'num' | 'str' | 'tpl' | 're' | 'p' | 'eof';
  v: string;
  s: number;
  e: number;
  /** a newline between this token and the one before */
  nl: boolean;
  /** template literal: cooked string parts and the tokens of each ${…} */
  parts?: string[];
  exprs?: Tok[][];
  flags?: string;
}

const PUNCT = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '=>', '==', '!=', '<=', '>=', '&&', '||', '??', '?.', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '**', '<<', '>>'];
const RE_BEFORE_KW = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'await', 'yield', 'else', 'do', 'instanceof']);

class ParseError extends Error {}

function unescapeChar(src: string, i: number): [string, number] {
  // src[i] is the character after the backslash; returns the cooked text and the index after the escape
  const c = src[i];
  switch (c) {
    case 'n': return ['\n', i + 1];
    case 't': return ['\t', i + 1];
    case 'r': return ['\r', i + 1];
    case 'b': return ['\b', i + 1];
    case 'f': return ['\f', i + 1];
    case 'v': return ['\v', i + 1];
    case '0': return ['\0', i + 1];
    case '\r': return ['', src[i + 1] === '\n' ? i + 2 : i + 1];
    case '\n': return ['', i + 1];
    case 'x': return [String.fromCharCode(parseInt(src.slice(i + 1, i + 3), 16)), i + 3];
    case 'u': {
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i);
        return [String.fromCodePoint(parseInt(src.slice(i + 2, end), 16)), end + 1];
      }
      return [String.fromCharCode(parseInt(src.slice(i + 1, i + 5), 16)), i + 5];
    }
    default: return [c ?? '', i + 1];
  }
}

function tokenize(src: string, start = 0, untilBrace = false): { toks: Tok[]; end: number } {
  const toks: Tok[] = [];
  let i = start;
  let nl = false;
  let depth = 0;
  const n = src.length;
  const prevAllowsRegex = () => {
    const p = toks[toks.length - 1];
    if (!p) return true;
    if (p.k === 'num' || p.k === 'str' || p.k === 'tpl' || p.k === 're') return false;
    if (p.k === 'id') return RE_BEFORE_KW.has(p.v);
    return !(p.v === ')' || p.v === ']' || p.v === '}');
  };
  while (i < n) {
    const c = src[i];
    if (c === '\n') {
      nl = true;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '﻿' || c === ' ') {
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      if (src.slice(i, stop).includes('\n')) nl = true;
      i = stop;
      continue;
    }
    const s = i;
    const push = (t: Omit<Tok, 's' | 'nl'>) => {
      toks.push({ ...t, s, nl });
      nl = false;
    };
    if (untilBrace && c === '}' && depth === 0) return { toks, end: i };
    if (/[A-Za-z_$\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$\u0080-￿]/.test(src[j])) j++;
      push({ k: 'id', v: src.slice(i, j), e: j });
      i = j;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      const m = /^(0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(\d[\d_]*)?\.?[\d_]*([eE][+-]?\d+)?)n?/.exec(src.slice(i))!;
      const j = i + Math.max(1, m[0].length);
      push({ k: 'num', v: src.slice(i, j).replace(/_/g, ''), e: j });
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let out = '';
      while (j < n && src[j] !== c) {
        if (src[j] === '\\') {
          const [t, k] = unescapeChar(src, j + 1);
          out += t;
          j = k;
        } else if (src[j] === '\n') throw new ParseError('unterminated string');
        else out += src[j++];
      }
      push({ k: 'str', v: out, e: j + 1 });
      i = j + 1;
      continue;
    }
    if (c === '`') {
      const parts: string[] = [];
      const exprs: Tok[][] = [];
      let j = i + 1;
      let cur = '';
      while (j < n && src[j] !== '`') {
        if (src[j] === '\\') {
          const [t, k] = unescapeChar(src, j + 1);
          cur += t;
          j = k;
        } else if (src[j] === '$' && src[j + 1] === '{') {
          parts.push(cur);
          cur = '';
          const r = tokenize(src, j + 2, true);
          exprs.push(r.toks);
          j = r.end + 1;
        } else cur += src[j++];
      }
      parts.push(cur);
      push({ k: 'tpl', v: src.slice(i, j + 1), e: j + 1, parts, exprs });
      i = j + 1;
      continue;
    }
    if (c === '/' && prevAllowsRegex()) {
      let j = i + 1;
      let cls = false;
      while (j < n) {
        const d = src[j];
        if (d === '\\') j += 2;
        else if (d === '\n') throw new ParseError('unterminated regex');
        else {
          if (d === '[') cls = true;
          else if (d === ']') cls = false;
          else if (d === '/' && !cls) break;
          j++;
        }
      }
      const body = src.slice(i + 1, j);
      let k = j + 1;
      while (k < n && /[a-z]/i.test(src[k])) k++;
      push({ k: 're', v: body, flags: src.slice(j + 1, k), e: k });
      i = k;
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i)) ?? c;
    if (p === '?.' && /\d/.test(src[i + 2] ?? '')) {
      push({ k: 'p', v: '?', e: i + 1 });
      i++;
      continue;
    }
    if (p === '{' || p === '(' || p === '[') depth++;
    else if (p === '}' || p === ')' || p === ']') depth--;
    push({ k: 'p', v: p, e: i + p.length });
    i += p.length;
  }
  if (untilBrace) throw new ParseError('unterminated template');
  toks.push({ k: 'eof', v: '', s: n, e: n, nl: true });
  return { toks, end: n };
}

// ───────────────────────────── syntax ─────────────────────────────

type Node = { s: number; e: number } & (
  | { t: 'str'; v: string }
  | { t: 'num'; v: number }
  | { t: 'bool'; v: boolean }
  | { t: 'null' }
  | { t: 'undef' }
  | { t: 'tpl'; parts: string[]; exprs: Node[] }
  | { t: 're'; src: string; flags: string }
  | { t: 'id'; name: string }
  | { t: 'member'; obj: Node; prop: string }
  | { t: 'index'; obj: Node; index: Node }
  | { t: 'call'; callee: Node; args: Node[] }
  | { t: 'new'; callee: Node; args: Node[] }
  | { t: 'arr'; items: Node[] }
  | { t: 'obj'; props: { key: string; value: Node; spread?: boolean }[] }
  | { t: 'spread'; arg: Node }
  | { t: 'fn'; params: Pat[]; body: Stmt[] | Node }
  | { t: 'await'; arg: Node }
  | { t: 'unary'; op: string; arg: Node }
  | { t: 'bin'; op: string; l: Node; r: Node }
  | { t: 'cond'; test: Node; yes: Node; no: Node }
  | { t: 'assign'; op: string; target: Node; value: Node }
  | { t: 'other' }
);

type Pat = { t: 'pid'; name: string } | { t: 'parr'; items: (Pat | null)[] } | { t: 'pobj'; props: { key: string; value: Pat }[] } | { t: 'pdef'; pat: Pat; def: Node };

type Stmt = { s: number; e: number } & (
  | { t: 'expr'; e2: Node }
  | { t: 'decl'; decls: { pat: Pat; init?: Node }[] }
  | { t: 'for'; pat: Pat; iter: Node; body: Stmt[] }
  | { t: 'block'; body: Stmt[] }
  | { t: 'ignore' }
  | { t: 'bad' }
  /** import { a, b as c } from './x' · import d from './x' · import * as ns from './x' */
  | { t: 'import'; from: string; names: { name: string; local: string }[] }
  /** function name(…) { … }: a helper */
  | { t: 'fndecl'; name: string; fn: Extract<Node, { t: 'fn' }> }
  | { t: 'ret'; arg?: Node }
);

const BIN: Record<string, number> = {
  '??': 1, '||': 2, '&&': 3, '|': 4, '^': 5, '&': 6, '==': 7, '!=': 7, '===': 7, '!==': 7,
  '<': 8, '>': 8, '<=': 8, '>=': 8, instanceof: 8, in: 8, '<<': 9, '>>': 9, '>>>': 9, '+': 10, '-': 10, '*': 11, '/': 11, '%': 11, '**': 12,
};
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '**=', '<<=', '>>=', '>>>=', '&=', '|=', '^=', '&&=', '||=', '??=']);

class Parser {
  toks: Tok[];
  i = 0;
  src: string;
  constructor(toks: Tok[], src: string) {
    this.toks = toks;
    this.src = src;
  }
  get cur(): Tok {
    return this.toks[this.i];
  }
  at(v: string, k = 0): boolean {
    const t = this.toks[this.i + k];
    return !!t && (t.k === 'p' || t.k === 'id') && t.v === v;
  }
  eat(v: string): boolean {
    if (this.at(v)) {
      this.i++;
      return true;
    }
    return false;
  }
  expect(v: string): Tok {
    if (!this.at(v)) throw new ParseError(`expected ${v}`);
    return this.toks[this.i++];
  }
  get prevEnd(): number {
    return this.toks[this.i - 1]?.e ?? 0;
  }

  // statements

  program(): Stmt[] {
    const out: Stmt[] = [];
    while (this.cur.k !== 'eof') out.push(this.statement());
    return out;
  }

  block(): Stmt[] {
    this.expect('{');
    const out: Stmt[] = [];
    while (!this.at('}')) {
      if (this.cur.k === 'eof') throw new ParseError('unterminated block');
      out.push(this.statement());
    }
    this.expect('}');
    return out;
  }

  /** a statement; one it cannot read is skipped to its end and kept as 'bad' */
  statement(): Stmt {
    const start = this.i;
    const s = this.cur.s;
    try {
      return this.statementInner();
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      this.i = start;
      this.skipStatement();
      return { t: 'bad', s, e: this.prevEnd };
    }
  }

  /** the end of a statement: ';' at depth 0, or a line break where the next line cannot continue this one */
  skipStatement(): void {
    let depth = 0;
    const startI = this.i;
    for (;;) {
      const t = this.cur;
      if (t.k === 'eof') return;
      if (depth === 0 && this.i > startI && t.k === 'p' && t.v === '}') return; // the enclosing block ends
      if (depth === 0 && this.i > startI && t.nl && !this.continues(this.toks[this.i - 1], t)) return;
      this.i++;
      if (t.k === 'p' && (t.v === '(' || t.v === '[' || t.v === '{')) depth++;
      else if (t.k === 'p' && (t.v === ')' || t.v === ']' || t.v === '}')) depth = Math.max(0, depth - 1);
      else if (depth === 0 && t.k === 'p' && t.v === ';') return;
    }
  }

  continues(prev: Tok, next: Tok): boolean {
    if (next.k === 'p' && ['.', '?.', ')', ']', '=>', '?', ':', ',', '+', '-', '*', '/', '&&', '||', '??', '=', '===', '!=='].includes(next.v)) return true;
    if (next.k === 'id' && ['else', 'catch', 'finally', 'as'].includes(next.v)) return true;
    if (prev.k === 'p' && !['}', ')', ']', ';'].includes(prev.v)) return true;
    return false;
  }

  semi(): void {
    if (this.eat(';')) return;
    if (this.at('}') || this.cur.k === 'eof' || this.cur.nl) return;
    throw new ParseError('expected end of statement');
  }

  statementInner(): Stmt {
    const t = this.cur;
    const s = t.s;
    if (this.eat(';')) return { t: 'ignore', s, e: this.prevEnd };
    if (t.k === 'id') {
      if (t.v === 'import' && !this.at('(', 1) && !this.at('.', 1)) {
        const start = this.i;
        try {
          return this.importDecl();
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
          this.i = start;
        }
        this.skipStatement();
        return { t: 'ignore', s, e: this.prevEnd };
      }
      if (t.v === 'return') {
        this.i++;
        const arg = this.at(';') || this.at('}') || this.cur.nl || this.cur.k === 'eof' ? undefined : this.expression();
        this.semi();
        return { t: 'ret', arg, s, e: this.prevEnd };
      }
      if ((t.v === 'function' || (t.v === 'async' && this.at('function', 1))) && this.toks[this.i + (t.v === 'async' ? 2 : 1)]?.k === 'id') {
        // a helper defined in the file: kept, so a call to it can be written out or recognised
        const start = this.i;
        const name = this.toks[this.i + (t.v === 'async' ? 2 : 1)].v;
        try {
          const fn = this.primary();
          if (fn.t === 'fn') return { t: 'fndecl', name, fn, s, e: this.prevEnd };
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
        }
        this.i = start;
      }
      if (t.v === 'export') {
        this.i++;
        if (this.at('default')) this.i++;
        return this.statementInner();
      }
      if ((t.v === 'type' || t.v === 'interface' || t.v === 'declare') && this.toks[this.i + 1]?.k === 'id' && !this.toks[this.i + 1].nl) {
        this.i++;
        this.skipStatement();
        return { t: 'ignore', s, e: this.prevEnd };
      }
      if (t.v === 'function' || (t.v === 'async' && this.at('function', 1)) || t.v === 'class') {
        // a helper defined in the spec: not a step; calls to it become TODO lines
        while (!this.at('{')) {
          if (this.cur.k === 'eof') throw new ParseError('eof');
          this.i++;
        }
        this.skipBraces();
        return { t: 'ignore', s, e: this.prevEnd };
      }
      if (t.v === 'const' || t.v === 'let' || t.v === 'var') {
        this.i++;
        const decls: { pat: Pat; init?: Node }[] = [];
        do {
          const pat = this.pattern();
          if (this.eat(':')) this.skipType([',', '=', ';']);
          const init = this.eat('=') ? this.assign() : undefined;
          decls.push({ pat, init });
        } while (this.eat(','));
        this.semi();
        return { t: 'decl', decls, s, e: this.prevEnd };
      }
      if (t.v === 'for') {
        this.i++;
        this.expect('(');
        if (!(this.eat('const') || this.eat('let') || this.eat('var'))) throw new ParseError('for without const');
        const pat = this.pattern();
        this.expect('of');
        const iter = this.assign();
        this.expect(')');
        const body = this.at('{') ? this.block() : [this.statement()];
        return { t: 'for', pat, iter, body, s, e: this.prevEnd };
      }
      if (['if', 'while', 'do', 'try', 'switch', 'return', 'throw', 'break', 'continue', 'with'].includes(t.v)) throw new ParseError(`${t.v} statement`);
    }
    if (this.at('{')) {
      const body = this.block();
      return { t: 'block', body, s, e: this.prevEnd };
    }
    const e2 = this.expression();
    this.semi();
    return { t: 'expr', e2, s, e: this.prevEnd };
  }

  /** import … from '…' (the statement's first token is `import`); `import type` and `import 'x'` import nothing */
  importDecl(): Stmt {
    const s = this.cur.s;
    this.expect('import');
    const names: { name: string; local: string }[] = [];
    if (this.at('type') && !this.at('from', 1) && !this.at(',', 1)) {
      this.skipStatement();
      return { t: 'ignore', s, e: this.prevEnd };
    }
    if (this.cur.k === 'str') {
      this.i++;
      this.semi();
      return { t: 'ignore', s, e: this.prevEnd };
    }
    if (this.cur.k === 'id' && !this.at('{') && !this.at('*')) {
      names.push({ name: 'default', local: this.cur.v });
      this.i++;
      this.eat(',');
    }
    if (this.eat('*')) {
      this.expect('as');
      names.push({ name: '*', local: this.cur.v });
      this.i++;
    } else if (this.eat('{')) {
      while (!this.at('}')) {
        if (this.at('type') && this.toks[this.i + 1]?.k === 'id' && !this.at(',', 1) && !this.at('}', 1) && !this.at('as', 1)) {
          // import { type Page }: a type, nothing at run time
          this.i += 2;
          if (this.eat('as')) this.i++;
        } else {
          const k = this.cur;
          if (k.k !== 'id' && k.k !== 'str') throw new ParseError('import name');
          this.i++;
          let local = k.v;
          if (this.eat('as')) {
            local = this.cur.v;
            this.i++;
          }
          names.push({ name: k.v, local });
        }
        if (!this.eat(',')) break;
      }
      this.expect('}');
    }
    this.expect('from');
    const from = this.cur;
    if (from.k !== 'str') throw new ParseError('import path');
    this.i++;
    if (this.at('with') || this.at('assert')) {
      this.i++;
      this.skipBraces();
    }
    this.semi();
    return { t: 'import', from: from.v, names, s, e: this.prevEnd };
  }

  skipBraces(): void {
    let depth = 0;
    do {
      const t = this.cur;
      if (t.k === 'eof') throw new ParseError('eof');
      if (t.k === 'p' && t.v === '{') depth++;
      else if (t.k === 'p' && t.v === '}') depth--;
      this.i++;
    } while (depth > 0);
  }

  /** a type annotation: skipped up to one of the stop tokens at depth 0 */
  skipType(stop: string[]): void {
    let depth = 0;
    for (;;) {
      const t = this.cur;
      if (t.k === 'eof') return;
      if (depth === 0 && t.k === 'p' && stop.includes(t.v)) return;
      if (t.k === 'p' && ['(', '[', '{', '<'].includes(t.v)) depth++;
      else if (t.k === 'p' && [')', ']', '}', '>'].includes(t.v)) {
        if (depth === 0) return;
        depth--;
      } else if (t.k === 'p' && t.v === '>>') depth = Math.max(0, depth - 2);
      this.i++;
    }
  }

  pattern(): Pat {
    let p: Pat;
    if (this.eat('[')) {
      const items: (Pat | null)[] = [];
      while (!this.at(']')) {
        if (this.at(',')) {
          items.push(null);
          this.i++;
          continue;
        }
        if (this.eat('...')) throw new ParseError('rest pattern');
        items.push(this.pattern());
        if (!this.eat(',')) break;
      }
      this.expect(']');
      p = { t: 'parr', items };
    } else if (this.eat('{')) {
      const props: { key: string; value: Pat }[] = [];
      while (!this.at('}')) {
        if (this.eat('...')) throw new ParseError('rest pattern');
        const k = this.cur;
        if (k.k !== 'id' && k.k !== 'str') throw new ParseError('pattern key');
        this.i++;
        const value: Pat = this.eat(':') ? this.pattern() : { t: 'pid', name: k.v };
        const withDef: Pat = this.eat('=') ? { t: 'pdef', pat: value, def: this.assign() } : value;
        props.push({ key: k.v, value: withDef });
        if (!this.eat(',')) break;
      }
      this.expect('}');
      p = { t: 'pobj', props };
    } else if (this.cur.k === 'id') {
      p = { t: 'pid', name: this.cur.v };
      this.i++;
    } else throw new ParseError('pattern');
    return p;
  }

  // expressions

  expression(): Node {
    const a = this.assign();
    if (this.at(',')) throw new ParseError('comma expression');
    return a;
  }

  isArrowAhead(): boolean {
    let k = this.i;
    if (this.toks[k]?.k === 'id' && this.toks[k].v === 'async' && !this.toks[k + 1]?.nl) k++;
    const t = this.toks[k];
    if (!t) return false;
    if (t.k === 'id' && this.toks[k + 1]?.k === 'p' && this.toks[k + 1].v === '=>') return true;
    if (!(t.k === 'p' && t.v === '(')) return false;
    let depth = 0;
    for (let j = k; j < this.toks.length; j++) {
      const x = this.toks[j];
      if (x.k === 'eof') return false;
      if (x.k === 'p' && (x.v === '(' || x.v === '[' || x.v === '{')) depth++;
      else if (x.k === 'p' && (x.v === ')' || x.v === ']' || x.v === '}')) {
        depth--;
        if (depth === 0) {
          const nx = this.toks[j + 1];
          return !!nx && nx.k === 'p' && (nx.v === '=>' || nx.v === ':');
        }
      }
    }
    return false;
  }

  arrow(): Node {
    const s = this.cur.s;
    if (this.at('async') && !this.toks[this.i + 1].nl) this.i++;
    const params: Pat[] = [];
    if (this.cur.k === 'id') {
      params.push({ t: 'pid', name: this.cur.v });
      this.i++;
    } else {
      this.expect('(');
      while (!this.at(')')) {
        let p = this.pattern();
        this.eat('?');
        if (this.eat(':')) this.skipType([',', ')', '=']);
        if (this.eat('=')) p = { t: 'pdef', pat: p, def: this.assign() };
        params.push(p);
        if (!this.eat(',')) break;
      }
      this.expect(')');
      if (this.eat(':')) this.skipType(['=>']);
    }
    this.expect('=>');
    const body = this.at('{') ? this.block() : this.assign();
    return { t: 'fn', params, body, s, e: this.prevEnd };
  }

  assign(): Node {
    if (this.isArrowAhead()) return this.arrow();
    const s = this.cur.s;
    const l = this.cond();
    if (this.cur.k === 'p' && ASSIGN.has(this.cur.v)) {
      const op = this.cur.v;
      this.i++;
      const value = this.assign();
      return { t: 'assign', op, target: l, value, s, e: this.prevEnd };
    }
    return l;
  }

  cond(): Node {
    const s = this.cur.s;
    const test = this.binary(0);
    if (this.eat('?')) {
      const yes = this.assign();
      this.expect(':');
      const no = this.assign();
      return { t: 'cond', test, yes, no, s, e: this.prevEnd };
    }
    return test;
  }

  binary(min: number): Node {
    const s = this.cur.s;
    let l = this.unary();
    for (;;) {
      const t = this.cur;
      if (t.k === 'id' && (t.v === 'as' || t.v === 'satisfies') && !t.nl) {
        this.i++;
        if (this.at('const')) this.i++;
        else this.skipType([',', ')', ']', '}', ';', '=', '?', ':']);
        continue;
      }
      const prec = t.k === 'p' || (t.k === 'id' && (t.v === 'instanceof' || t.v === 'in')) ? BIN[t.v] : undefined;
      if (prec === undefined || prec <= min) break;
      this.i++;
      const r = this.binary(t.v === '**' ? prec - 1 : prec);
      l = { t: 'bin', op: t.v, l, r, s, e: this.prevEnd };
    }
    return l;
  }

  unary(): Node {
    const t = this.cur;
    const s = t.s;
    if (t.k === 'id' && t.v === 'await') {
      this.i++;
      const arg = this.unary();
      return { t: 'await', arg, s, e: this.prevEnd };
    }
    if ((t.k === 'p' && ['!', '-', '+', '~', '++', '--'].includes(t.v)) || (t.k === 'id' && ['typeof', 'void', 'delete'].includes(t.v))) {
      this.i++;
      const arg = this.unary();
      return { t: 'unary', op: t.v, arg, s, e: this.prevEnd };
    }
    return this.postfix();
  }

  args(): Node[] {
    this.expect('(');
    const out: Node[] = [];
    while (!this.at(')')) {
      if (this.at('...')) {
        const s = this.cur.s;
        this.i++;
        const arg = this.assign();
        out.push({ t: 'spread', arg, s, e: this.prevEnd });
      } else out.push(this.assign());
      if (!this.eat(',')) break;
    }
    this.expect(')');
    return out;
  }

  postfix(): Node {
    const s = this.cur.s;
    let n = this.primary();
    for (;;) {
      const t = this.cur;
      if (t.k === 'p' && (t.v === '.' || t.v === '?.')) {
        this.i++;
        if (t.v === '?.' && this.at('(')) {
          n = { t: 'call', callee: n, args: this.args(), s, e: this.prevEnd };
          continue;
        }
        if (t.v === '?.' && this.at('[')) continue;
        const p = this.cur;
        if (p.k !== 'id') throw new ParseError('property name');
        this.i++;
        n = { t: 'member', obj: n, prop: p.v, s, e: this.prevEnd };
      } else if (t.k === 'p' && t.v === '[' && !t.nl) {
        this.i++;
        const index = this.expression();
        this.expect(']');
        n = { t: 'index', obj: n, index, s, e: this.prevEnd };
      } else if (t.k === 'p' && t.v === '(' && !t.nl) {
        n = { t: 'call', callee: n, args: this.args(), s, e: this.prevEnd };
      } else if (t.k === 'p' && t.v === '!' && !t.nl) {
        this.i++; // TypeScript non-null assertion
      } else if (t.k === 'p' && t.v === '<' && n.t !== 'num' && this.genericCallAhead()) {
        this.skipType(['(']);
      } else if (t.k === 'p' && (t.v === '++' || t.v === '--') && !t.nl) {
        this.i++;
        n = { t: 'other', s, e: this.prevEnd };
      } else if (t.k === 'tpl' && !t.nl) {
        throw new ParseError('tagged template');
      } else break;
    }
    return n;
  }

  /** f<T>(…): a type argument list followed by a call */
  genericCallAhead(): boolean {
    let depth = 0;
    for (let j = this.i; j < this.toks.length && j < this.i + 40; j++) {
      const x = this.toks[j];
      if (x.k === 'p' && x.v === '<') depth++;
      else if (x.k === 'p' && x.v === '>') {
        depth--;
        if (depth === 0) return this.toks[j + 1]?.k === 'p' && this.toks[j + 1].v === '(';
      } else if (x.k === 'p' && [';', '&&', '||'].includes(x.v)) return false;
      // object types are type arguments too: base.extend<{ world: World }>(…)
    }
    return false;
  }

  primary(): Node {
    const t = this.cur;
    const s = t.s;
    const done = (n: Record<string, unknown>): Node => ({ ...n, s, e: this.prevEnd }) as Node;
    switch (t.k) {
      case 'num':
        this.i++;
        return done({ t: 'num', v: Number(t.v.replace(/n$/, '')) });
      case 'str':
        this.i++;
        return done({ t: 'str', v: t.v });
      case 're':
        this.i++;
        return done({ t: 're', src: t.v, flags: t.flags ?? '' });
      case 'tpl': {
        this.i++;
        const exprs = t.exprs!.map((toks) => {
          const p = new Parser([...toks, { k: 'eof', v: '', s: t.e, e: t.e, nl: true }], this.src);
          const e = p.expression();
          if (p.cur.k !== 'eof') throw new ParseError('template expression');
          return e;
        });
        return done({ t: 'tpl', parts: t.parts!, exprs });
      }
      case 'id': {
        if (t.v === 'true' || t.v === 'false') {
          this.i++;
          return done({ t: 'bool', v: t.v === 'true' });
        }
        if (t.v === 'null') {
          this.i++;
          return done({ t: 'null' });
        }
        if (t.v === 'undefined') {
          this.i++;
          return done({ t: 'undef' });
        }
        if (t.v === 'new') {
          this.i++;
          const callee = this.primaryNoCall();
          const args = this.at('(') ? this.args() : [];
          return done({ t: 'new', callee, args });
        }
        if (t.v === 'function' || (t.v === 'async' && this.at('function', 1))) {
          // function () { … } as a describe or test body
          if (t.v === 'async') this.i++;
          this.i++;
          if (this.cur.k === 'id') this.i++;
          if (this.at('<')) this.skipType(['(']);
          const params: Pat[] = [];
          this.expect('(');
          while (!this.at(')')) {
            let p = this.pattern();
            this.eat('?');
            if (this.eat(':')) this.skipType([',', ')', '=']);
            if (this.eat('=')) p = { t: 'pdef', pat: p, def: this.assign() };
            params.push(p);
            if (!this.eat(',')) break;
          }
          this.expect(')');
          if (this.eat(':')) this.skipType(['{']);
          const body = this.block();
          return done({ t: 'fn', params, body });
        }
        if (t.v === 'class') throw new ParseError('class expression');
        if (t.v === 'import' && this.at('.', 1)) {
          this.i += 2;
          const p = this.cur;
          this.i++;
          return done({ t: 'member', obj: { t: 'id', name: 'import', s, e: s + 6 }, prop: p.v });
        }
        this.i++;
        return done({ t: 'id', name: t.v });
      }
      case 'p': {
        if (t.v === '(') {
          this.i++;
          const e = this.expression();
          this.expect(')');
          return e;
        }
        if (t.v === '[') {
          this.i++;
          const items: Node[] = [];
          while (!this.at(']')) {
            if (this.at('...')) {
              const ss = this.cur.s;
              this.i++;
              const arg = this.assign();
              items.push({ t: 'spread', arg, s: ss, e: this.prevEnd });
            } else items.push(this.assign());
            if (!this.eat(',')) break;
          }
          this.expect(']');
          return done({ t: 'arr', items });
        }
        if (t.v === '{') {
          this.i++;
          const props: { key: string; value: Node; spread?: boolean }[] = [];
          while (!this.at('}')) {
            if (this.eat('...')) {
              const value = this.assign();
              props.push({ key: '...', value, spread: true });
            } else {
              const k = this.cur;
              if (k.k !== 'id' && k.k !== 'str' && k.k !== 'num') throw new ParseError('object key');
              this.i++;
              if (this.at('(')) throw new ParseError('method');
              if (this.eat(':')) props.push({ key: k.v, value: this.assign() });
              else if (k.k === 'id') props.push({ key: k.v, value: { t: 'id', name: k.v, s: k.s, e: k.e } });
              else throw new ParseError('object key');
            }
            if (!this.eat(',')) break;
          }
          this.expect('}');
          return done({ t: 'obj', props });
        }
        throw new ParseError(`unexpected ${t.v}`);
      }
      default:
        throw new ParseError('unexpected end');
    }
  }

  primaryNoCall(): Node {
    const s = this.cur.s;
    let n = this.primary();
    while (this.at('.')) {
      this.i++;
      const p = this.cur;
      this.i++;
      n = { t: 'member', obj: n, prop: p.v, s, e: this.prevEnd };
    }
    return n;
  }
}

// ───────────────────────────── values ─────────────────────────────

interface Loc {
  by: 'role' | 'label' | 'testid' | 'text' | 'placeholder' | 'css' | 'title' | 'alt';
  value?: Text;
  name?: Text;
  exact?: boolean;
  level?: number;
  states?: Record<string, boolean>;
  hasText?: Text;
  nth?: number;
  last?: boolean;
  scope?: Loc;
}

/** a string (with agentsurf ${name} placeholders in it) or a regular expression */
type Text = { re?: false; s: string } | { re: true; src: string; flags: string };

type Val =
  | { k: 'str'; v: string }
  | { k: 'num'; v: number }
  | { k: 'bool'; v: boolean }
  | { k: 'nil' }
  | { k: 're'; src: string; flags: string }
  | { k: 'arr'; items: Val[] }
  /** same: what `x[key] = await locator.allInnerTexts()` recorded into it (expect(same=…)) */
  | { k: 'obj'; props: Record<string, Val>; spreads?: Node[]; same?: string }
  /** an `# each:` value: written ${name} in steps, quoted unless every value is a number */
  | { k: 'var'; name: string; num: boolean }
  | { k: 'loc'; loc: Loc }
  | { k: 'page' }
  | { k: 'keyboard' }
  | { k: 'expect' }
  | { k: 'test' }
  | { k: 'fixture'; name: string }
  | { k: 'dir'; path: string }
  | { k: 'fn'; node: Extract<Node, { t: 'fn' }> }
  /** declared in the spec but not convertible: using it makes the step a TODO */
  | { k: 'opaque'; why: string }
  /** a function of the spec or of a module it imports (./harness): recognised or written out where it is called */
  | { k: 'helper'; name: string; fn: Extract<Node, { t: 'fn' }>; mod: Module }
  /** an export of a module that could not be read, by its path */
  | { k: 'imported'; path: string; name: string }
  /** what a console / failed-request watcher collects (page.on('console' | 'pageerror' | 'response' | 'requestfailed', …)) */
  | { k: 'errlog'; console: boolean; requests: boolean }
  /** the newest email, read through a Mailpit helper: the mail(...) step it became */
  | { k: 'mail'; line: Line; opts: [string, Arg][] }
  /** the text of that email: ${mail.text} */
  | { k: 'mailtext' }
  /** readFileSync(file): its size is known when converting */
  | { k: 'bytes'; n: number };

/** a source file the spec's helpers and fixtures come from (the spec itself, or ./harness.ts) */
interface Module {
  file: string;
  src: string;
  env: Env;
}

class Unsupported extends Error {}
const no = (why: string): never => {
  throw new Unsupported(why);
};

type Env = Map<string, Val>;

interface Ctx {
  navigationWrappers: Set<string>;
  src: string;
  file: string;
  cwd: string;
  /** custom fixtures used, and which of their properties */
  fixtures: Map<string, Set<string>>;
  /** fixtures defined by test.extend({ name: async ({ baseURL }, use) => use(await makeWorld(baseURL)) }): the # setup: line */
  fixtureDefs: Map<string, { cmd: string; worker: boolean }>;
  /** modules read for their helpers, by path */
  modules: Map<string, Module>;
}

function str(v: Val, what = 'value'): string {
  switch (v.k) {
    case 'str': return v.v;
    case 'num': return String(v.v);
    case 'bool': return String(v.v);
    case 'var': return '${' + v.name + '}';
    case 'mailtext': return '${mail.text}';
    default: return no(`${what} is not a string`);
  }
}

function textOf(v: Val, what = 'value'): Text {
  if (v.k === 're') return { re: true, src: v.src, flags: v.flags };
  return { s: str(v, what) };
}

const META = /[.*+?()[\]{}|^$]/;
/** the plain text a regex stands for when it has no pattern in it (/Saved\. Staff/ → "Saved. Staff"), else undefined */
export function reLiteral(src: string, opts: { anchors?: boolean } = {}): string | undefined {
  let s = src;
  if (opts.anchors) s = s.replace(/^\^/, '').replace(/(?<!\\)\$$/, '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') {
      const d = s[i + 1];
      if (d === undefined || /[A-Za-z0-9]/.test(d)) return undefined; // \d \w \s \b \1 …
      out += d;
      i++;
    } else if (META.test(c)) return undefined;
    else out += c;
  }
  return out;
}

function evalNode(n: Node, env: Env, ctx: Ctx): Val {
  switch (n.t) {
    case 'str': return { k: 'str', v: n.v };
    case 'num': return { k: 'num', v: n.v };
    case 'bool': return { k: 'bool', v: n.v };
    case 'null': case 'undef': return { k: 'nil' };
    case 're': return { k: 're', src: n.src, flags: n.flags };
    case 'tpl': {
      let s = n.parts[0];
      n.exprs.forEach((e, i) => {
        s += str(evalNode(e, env, ctx), 'a ${…} in a template') + n.parts[i + 1];
      });
      return { k: 'str', v: s };
    }
    case 'id': {
      const v = env.get(n.name);
      if (!v) return no(`'${n.name}' is not known here`);
      if (v.k === 'opaque') return no(v.why);
      return v;
    }
    case 'arr': return { k: 'arr', items: n.items.map((x) => (x.t === 'spread' ? no('spread') : evalNode(x, env, ctx))) };
    case 'obj': {
      const props: Record<string, Val> = {};
      const spreads: Node[] = [];
      for (const p of n.props) {
        if (p.spread) spreads.push(p.value);
        else props[p.key] = evalNode(p.value, env, ctx);
      }
      return { k: 'obj', props, ...(spreads.length ? { spreads } : {}) };
    }
    case 'await': return evalNode(n.arg, env, ctx);
    case 'unary':
      if (n.op === '-') {
        const v = evalNode(n.arg, env, ctx);
        if (v.k === 'num') return { k: 'num', v: -v.v };
      }
      if (n.op === '!') {
        const v = evalNode(n.arg, env, ctx);
        if (v.k === 'bool') return { k: 'bool', v: !v.v };
      }
      return no('an expression');
    case 'bin': {
      if (n.op === '+') {
        const l = evalNode(n.l, env, ctx);
        const r = evalNode(n.r, env, ctx);
        if (l.k === 'num' && r.k === 'num') return { k: 'num', v: l.v + r.v };
        return { k: 'str', v: str(l) + str(r) };
      }
      if (n.op === '*' || n.op === '-' || n.op === '/') {
        const l = evalNode(n.l, env, ctx);
        const r = evalNode(n.r, env, ctx);
        if (l.k === 'num' && r.k === 'num') return { k: 'num', v: n.op === '*' ? l.v * r.v : n.op === '-' ? l.v - r.v : l.v / r.v };
      }
      return no('an expression');
    }
    case 'member': {
      if (n.obj.t === 'member' && n.obj.prop === 'meta' && n.obj.obj.t === 'id' && n.obj.obj.name === 'import') {
        if (n.prop === 'dirname') return { k: 'dir', path: dirname(ctx.file) };
        return no(`import.meta.${n.prop}`);
      }
      const o = evalNode(n.obj, env, ctx);
      if (o.k === 'fixture') {
        if (!ctx.fixtures.has(o.name)) ctx.fixtures.set(o.name, new Set());
        ctx.fixtures.get(o.name)!.add(n.prop);
        return { k: 'str', v: '${' + n.prop + '}' };
      }
      if (o.k === 'obj' && n.prop in o.props) return o.props[n.prop];
      if (o.k === 'mail') {
        // Mailpit's message JSON: Subject, Text (agentsurf: ${mail.subject}, ${mail.text})
        if (/^subject$/i.test(n.prop)) return { k: 'str', v: '${mail.subject}' };
        if (/^text$/i.test(n.prop)) return { k: 'mailtext' };
        return no(`the mail's ${n.prop}`);
      }
      if (o.k === 'bytes' && (n.prop === 'length' || n.prop === 'byteLength' || n.prop === 'size')) return { k: 'num', v: o.n };
      if (o.k === 'page' && n.prop === 'keyboard') return { k: 'keyboard' };
      if (o.k === 'expect' && n.prop === 'soft') return { k: 'expect' };
      if ((o.k === 'arr' || o.k === 'str') && n.prop === 'length') return { k: 'num', v: o.k === 'arr' ? o.items.length : o.v.length };
      return no(`.${n.prop}`);
    }
    case 'index': {
      const o = evalNode(n.obj, env, ctx);
      const i = evalNode(n.index, env, ctx);
      if (o.k === 'arr' && i.k === 'num' && o.items[i.v]) return o.items[i.v];
      if (o.k === 'obj' && (i.k === 'str' || i.k === 'num') && String(i.v) in o.props) return o.props[String(i.v)];
      return no('an index');
    }
    case 'new': {
      if (n.callee.t !== 'id' || n.callee.name !== 'RegExp' || env.has('RegExp') || !n.args.length || n.args.length > 2) return no('a constructor');
      const source = evalNode(n.args[0], env, ctx);
      const flags = n.args[1] && evalNode(n.args[1], env, ctx);
      if (source.k !== 'str' || source.v.includes('${') || (flags && flags.k !== 'str')) return no('a dynamic pattern');
      return pattern(source.v, flags?.v ?? '');
    }
    case 'fn': return { k: 'fn', node: n };
    case 'call': return evalCall(n, env, ctx);
    default: return no('an expression');
  }
}

const ROLE_STATES = ['checked', 'disabled', 'expanded', 'pressed', 'selected'];

/** calls that make a value: locators, path.join */
function evalCall(n: Extract<Node, { t: 'call' }>, env: Env, ctx: Ctx): Val {
  const c = n.callee;
  // join(import.meta.dirname, '..', 'app', 'card.png') / path.join / resolve
  const fname = c.t === 'id' ? c.name : c.t === 'member' && c.obj.t === 'id' && c.obj.name === 'path' ? c.prop : undefined;
  if ((fname === 'join' || fname === 'resolve') && n.args.length && (c.t === 'member' || !env.has(fname))) {
    const parts = n.args.map((a) => {
      const v = evalNode(a, env, ctx);
      return v.k === 'dir' ? v.path : str(v, 'a path');
    });
    const p = fname === 'join' ? join(...parts) : resolve(...parts);
    return isAbsolute(p) ? { k: 'dir', path: p } : { k: 'str', v: p };
  }
  // readFileSync(file).length / statSync(file).size: the file is there when converting
  const fsName = c.t === 'id' ? c.name : c.t === 'member' && c.obj.t === 'id' && c.obj.name === 'fs' ? c.prop : undefined;
  if ((fsName === 'readFileSync' || fsName === 'statSync') && n.args.length && (c.t === 'member' || !env.has(fsName))) {
    const v = evalNode(n.args[0], env, ctx);
    const path = v.k === 'dir' ? v.path : resolve(ctx.cwd, str(v, 'a path'));
    if (n.args.length > 1 && fsName === 'readFileSync') return no('readFileSync with an encoding');
    try {
      return { k: 'bytes', n: statSync(path).size };
    } catch {
      return no(`${path} is not there`);
    }
  }
  if (c.t !== 'member') return no(c.t === 'id' ? `${c.name}() is the spec's own function` : 'a call');
  // test.extend({ world: async ({ baseURL }, use) => use(await makeWorld(baseURL)) })
  if (c.prop === 'extend' && c.obj.t === 'id' && env.get(c.obj.name)?.k === 'test') {
    if (n.args[0]?.t === 'obj') defineFixtures(n.args[0], env, ctx);
    return { k: 'test' };
  }
  const recv = evalNode(c.obj, env, ctx);
  // /\b(\d{6})\b/.exec(mail.Text)[1] · mail.Text.match(/\d{6}/)[0]: the code in the email, ${mail.code}
  if ((recv.k === 're' && c.prop === 'exec') || (recv.k === 'mailtext' && c.prop === 'match')) {
    const re = recv.k === 're' ? recv : evalNode(n.args[0] ?? no('a pattern'), env, ctx);
    const on = recv.k === 're' ? evalNode(n.args[0] ?? no('a text'), env, ctx) : recv;
    if (re.k !== 're' || on.k !== 'mailtext') return no(`${c.prop}() on a value`);
    const groups = codePattern(re.src);
    if (groups === undefined) return no(`the pattern /${re.src}/ on the mail's text (only a 4 to 8 digit code is \${mail.code})`);
    return { k: 'arr', items: Array.from({ length: groups + 1 }, () => ({ k: 'str', v: '${mail.code}' }) as Val) };
  }
  const args = n.args.map((a) => (a.t === 'spread' ? no('spread') : evalNode(a, env, ctx)));
  const opt = (i: number): Record<string, Val> => {
    const a = args[i];
    if (!a) return {};
    if (a.k !== 'obj' || a.spreads) return no('options');
    return a.props;
  };
  const p = c.prop;
  if (recv.k === 'page' || recv.k === 'loc') {
    const scope = recv.k === 'loc' ? recv.loc : undefined;
    const mk = (loc: Loc): Val => ({ k: 'loc', loc: scope ? { ...loc, scope } : loc });
    const exactOf = (o: Record<string, Val>) => (o.exact?.k === 'bool' ? o.exact.v : undefined);
    const known = (o: Record<string, Val>, keys: string[]) => {
      for (const k of Object.keys(o)) if (!keys.includes(k)) no(`option ${k}`);
    };
    switch (p) {
      case 'getByRole': {
        const o = opt(1);
        known(o, ['name', 'exact', 'level', 'includeHidden', ...ROLE_STATES]);
        const loc: Loc = { by: 'role', value: { s: str(args[0], 'a role') } };
        if (o.name) loc.name = textOf(o.name, 'a name');
        if (exactOf(o)) loc.exact = true;
        if (o.level) loc.level = Number(str(o.level));
        for (const k of ROLE_STATES) {
          const sv = o[k];
          if (sv?.k === 'bool') (loc.states ??= {})[k] = sv.v;
        }
        return mk(loc);
      }
      case 'getByLabel': case 'getByText': case 'getByPlaceholder': case 'getByTitle': case 'getByAltText': case 'getByTestId': {
        const o = opt(1);
        known(o, ['exact']);
        const by = ({ getByLabel: 'label', getByText: 'text', getByPlaceholder: 'placeholder', getByTitle: 'title', getByAltText: 'alt', getByTestId: 'testid' } as const)[p];
        const loc: Loc = { by, value: textOf(args[0]) };
        if (exactOf(o)) loc.exact = true;
        return mk(loc);
      }
      case 'locator': {
        const o = opt(1);
        known(o, ['hasText']);
        const loc = selectorLoc(str(args[0], 'a selector'));
        if (o.hasText) loc.hasText = textOf(o.hasText);
        return mk(loc);
      }
    }
    if (scope) {
      const loc = { ...scope };
      switch (p) {
        case 'first':
          if (loc.nth !== undefined || loc.last) no('first() after nth()');
          return { k: 'loc', loc: { ...loc, nth: 1 } };
        case 'last':
          if (loc.nth !== undefined) no('last() after nth()');
          return { k: 'loc', loc: { ...loc, last: true } };
        case 'nth': {
          const i = args[0];
          if (i?.k !== 'num') return no('nth() of a value');
          if (loc.nth !== undefined || loc.last) no('nth() twice');
          return i.v < 0 ? (i.v === -1 ? { k: 'loc', loc: { ...loc, last: true } } : no('nth(-n)')) : { k: 'loc', loc: { ...loc, nth: i.v + 1 } };
        }
        case 'filter': {
          const o = opt(0);
          known(o, ['hasText']);
          if (loc.hasText) no('filter() twice');
          if (!o.hasText) return no('filter() without hasText');
          return { k: 'loc', loc: { ...loc, hasText: textOf(o.hasText) } };
        }
      }
    }
  }
  return no(`${p}()`);
}

/** page.locator('…'): CSS, or one of Playwright's selector engines agentsurf has a keyword for */
function selectorLoc(sel: string): Loc {
  const s = sel.trim();
  let m: RegExpExecArray | null;
  if ((m = /^text\s*=\s*(.*)$/s.exec(s))) {
    const t = m[1].trim();
    const q = /^(["'])(.*)\1$/s.exec(t);
    return q ? { by: 'text', value: { s: q[2] }, exact: true } : { by: 'text', value: { s: t } };
  }
  if ((m = /^(?:data-testid|data-test-id)\s*=\s*(.*)$/s.exec(s))) return { by: 'testid', value: { s: m[1].trim().replace(/^(["'])(.*)\1$/s, '$2') } };
  if ((m = /^id\s*=\s*(.*)$/s.exec(s))) return { by: 'css', value: { s: `#${m[1].trim()}` } };
  if ((m = /^css\s*=\s*(.*)$/s.exec(s))) return selectorLoc(m[1]);
  if (/^(xpath\s*=|\/\/|\.\.|internal:|role\s*=|nth\s*=|react\s*=|vue\s*=)/.test(s) || /\s>>\s|:has-text\(|:text(-is|-matches)?\(|:visible\b|:nth-match\(|:right-of\(|:left-of\(|:above\(|:below\(|:near\(/.test(s)) return no(`selector '${s}'`);
  return { by: 'css', value: { s } };
}

/** /\b(\d{6})\b/: a run of digits agentsurf's ${mail.code} stands for (its first 4 to 8 digit code); the number of groups, else undefined */
export function codePattern(src: string): number | undefined {
  let s = src.replace(/^\^/, '').replace(/\$$/, '');
  s = s.replace(/^(\\b)+/, '').replace(/(\\b)+$/, '');
  let groups = 0;
  const g = /^\((?:\?:)?(.*)\)$/.exec(s);
  if (g) {
    groups = s.startsWith('(?:') ? 0 : 1;
    s = g[1].replace(/^(\\b)+/, '').replace(/(\\b)+$/, '');
  }
  const m = /^(?:\\d|\[0-9\])\{(\d)(?:,(\d))?\}$/.exec(s);
  if (!m) return undefined;
  const lo = Number(m[1]);
  const hi = m[2] === undefined ? lo : Number(m[2]);
  return lo >= 4 && hi <= 8 && lo <= hi ? groups : undefined;
}

/** the file a relative import names: ./harness → ./harness.ts */
function resolveModule(from: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) return undefined;
  const base = resolve(dirname(from), spec);
  const tries = [base, ...['.ts', '.mts', '.tsx', '.js', '.mjs', '.cjs'].map((e) => base + e), base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), join(base, 'index.ts'), join(base, 'index.js')];
  for (const f of tries) {
    try {
      if (existsSync(f) && statSync(f).isFile()) return f;
    } catch {}
  }
  return undefined;
}

/** a module's helpers, fixtures and imports: read once */
function loadModule(file: string, ctx: Ctx): Module | undefined {
  const known = ctx.modules.get(file);
  if (known) return known;
  let src: string;
  let stmts: Stmt[];
  try {
    src = readFileSync(file, 'utf8');
    stmts = new Parser(tokenize(src).toks, src).program();
  } catch {
    return undefined;
  }
  const mod: Module = { file, src, env: new Map() };
  ctx.modules.set(file, mod);
  const mctx: Ctx = { ...ctx, src, file };
  for (const st of stmts) {
    if (st.t === 'import') bindImport(st, mod.env, mctx);
    else if (st.t === 'fndecl') {
      mod.env.set(st.name, { k: 'helper', name: st.name, fn: st.fn, mod });
      if (/\bexport\s+default\s*$/.test(src.slice(Math.max(0, st.s - 40), st.s))) mod.env.set('default', { k: 'helper', name: 'default', fn: st.fn, mod });
    }
    else if (st.t === 'decl') for (const d of st.decls) declare(d, mod.env, mctx, mod, 'in ' + file);
  }
  return mod;
}

/** const x = …: its value, a helper for an arrow function, else a value that makes its users TODO lines */
function declare(d: { pat: Pat; init?: Node }, env: Env, ctx: Ctx, mod: Module, where = ''): boolean {
  if (d.init?.t === 'fn' && d.pat.t === 'pid') {
    env.set(d.pat.name, { k: 'helper', name: d.pat.name, fn: d.init, mod });
    return true;
  }
  try {
    bindPattern(d.pat, d.init ? evalNode(d.init, env, ctx) : undefined, env, 'declared without a value');
    return true;
  } catch (e) {
    if (!(e instanceof Unsupported)) throw e;
    bindPattern(d.pat, undefined, env, `${ctx.src.slice(d.init!.s, d.init!.e).replace(/\s+/g, ' ').slice(0, 80)}${where ? ' ' + where : ''} was not converted`);
    return false;
  }
}

/** import { a } from '@playwright/test' / './harness': the names it gives, where they are known */
function bindImport(st: Extract<Stmt, { t: 'import' }>, env: Env, ctx: Ctx): void {
  if (st.from === '@playwright/test' || st.from === 'playwright/test') {
    for (const { name, local } of st.names) {
      if (name === 'test') env.set(local, { k: 'test' });
      else if (name === 'expect') env.set(local, { k: 'expect' });
    }
    return;
  }
  const file = resolveModule(ctx.file, st.from);
  if (!file) return;
  const mod = /\.(m?ts|tsx|m?js|cjs)$/.test(file) ? loadModule(file, ctx) : undefined;
  for (const { name, local } of st.names) {
    if (name === '*') continue;
    let v = mod?.env.get(name);
    // test / expect from a harness that extends Playwright's in a way not followed here: still Playwright's
    if (v?.k === 'opaque' && (name === 'test' || name === 'expect')) v = { k: name };
    if (v) env.set(local, v);
    else if (!mod) env.set(local, { k: 'imported', path: file, name });
  }
}

/**
 * test.extend({ world: async ({ baseURL }, use) => use(await makeWorld(baseURL)) }): a fixture whose value is what a
 * function of a module returns for the base address is agentsurf's `# setup: import app/world.mjs#makeWorld`
 * (the same call, made by the runner before the test; worker-scoped fixtures run once per file).
 */
function defineFixtures(obj: Extract<Node, { t: 'obj' }>, env: Env, ctx: Ctx): void {
  for (const p of obj.props) {
    if (p.spread) continue;
    let fnNode = p.value;
    let worker = false;
    if (fnNode.t === 'arr' && fnNode.items[0]?.t === 'fn') {
      const o = fnNode.items[1];
      if (o?.t === 'obj') worker = o.props.some((q) => q.key === 'scope' && q.value.t === 'str' && q.value.v === 'worker');
      fnNode = fnNode.items[0];
    }
    if (fnNode.t !== 'fn') continue;
    const [deps, useP] = fnNode.params;
    const useName = useP?.t === 'pid' ? useP.name : undefined;
    if (!useName) continue;
    // the fixture may need only baseURL
    let baseName: string | undefined;
    if (deps?.t === 'pobj') {
      if (deps.props.some((q) => q.key !== 'baseURL')) continue;
      const b = deps.props[0]?.value;
      baseName = b?.t === 'pid' ? b.name : undefined;
    } else if (deps) continue;
    const body = Array.isArray(fnNode.body) ? (fnNode.body.length === 1 && fnNode.body[0].t === 'expr' ? fnNode.body[0].e2 : undefined) : fnNode.body;
    const strip = (x: Node | undefined) => (x?.t === 'await' ? x.arg : x);
    const useCall = strip(body);
    if (useCall?.t !== 'call' || useCall.callee.t !== 'id' || useCall.callee.name !== useName || useCall.args.length !== 1) continue;
    const made = strip(useCall.args[0]);
    if (made?.t !== 'call' || made.callee.t !== 'id') continue;
    if (!made.args.every((a) => a.t === 'id' && a.name === baseName)) continue;
    const f = env.get(made.callee.name);
    const where = f?.k === 'helper' ? { path: f.mod.file, name: f.name } : f?.k === 'imported' ? f : undefined;
    if (!where || !/\.(mjs|js|cjs|ts|mts)$/.test(where.path)) continue;
    const rel = relative(ctx.cwd, where.path) || where.path;
    ctx.fixtureDefs.set(p.key, { cmd: `import ${rel}${where.name === 'default' ? '' : '#' + where.name}`, worker });
  }
}

// ───────────────────────────── output ─────────────────────────────

/** an agentsurf string literal: '…' with \' for a quote; \d, \. and other escapes stay as written */
export function quote(s: string): string {
  let out = "'";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') out += /['nt\\]/.test(s[i + 1] ?? '\\') ? '\\\\' : '\\';
    else if (c === "'") out += "\\'";
    else if (c === '\n') out += '\\n';
    else if (c === '\t') out += '\\t';
    else out += c;
  }
  return out + "'";
}

type Arg = string | number | { raw: string };
const lit = (a: Arg) => (typeof a === 'number' ? String(a) : typeof a === 'string' ? quote(a) : a.raw);
function step(verb: string, args: Arg[], opts: [string, Arg][] = []): string {
  return `${verb}(${[...args.map(lit), ...opts.map(([k, v]) => `${k}=${lit(v)}`)].join(', ')})`;
}
function argOf(v: Val, what = 'value'): Arg {
  if (v.k === 'num') return v.v;
  if (v.k === 'var') return v.num ? { raw: '${' + v.name + '}' } : '${' + v.name + '}';
  return str(v, what);
}

/** a text as a name: plain, a regex that is plain text, or '/re/flags' (allowed only where agentsurf takes patterns) */
function nameArg(t: Text, patterns: boolean): string {
  if (!t.re) return t.s;
  // agentsurf names match a substring, case-insensitively: /Showing their code/i is 'Showing their code'
  const plain = reLiteral(t.src);
  if (plain !== undefined) return plain;
  if (patterns) return `/${t.src}/${t.flags.replace(/[gy]/g, '')}`;
  // where no pattern is taken (the target of an action), /^Delete/ is taken as the text 'Delete'
  const loose = reLiteral(t.src, { anchors: true });
  if (loose !== undefined) return loose;
  return no(`the pattern /${t.src}/`);
}

/** in='…': a locator as the scope of a step */
function scopeOf(l: Loc): string {
  const part = scopePart(l);
  if (part.includes(' >> ')) return no('ambiguous scope');
  return l.scope ? `${scopeOf(l.scope)} >> ${part}` : part;
}

function scopePart(l: Loc): string {
  if (l.level !== undefined || l.states || l.exact) return no('unsupported scope options');
  if (l.nth !== undefined || l.last) return no('first()/nth()/last() on a scope');
  if (l.by === 'role') {
    const role = (l.value as { s: string }).s;
    if (l.name && l.hasText) return no('a scope with both name and hasText');
    const text = l.name ?? l.hasText;
    const name = text?.re ? regexArg(text) : text?.s;
    return name === undefined ? role : `${role}:${name}`;
  }
  if (l.hasText) return no('filter({ hasText }) on a scope that is not a role');
  if (l.by === 'css') return `css=${(l.value as { s: string }).s}`;
  if (l.by === 'testid') return `css=[data-testid="${(l.value as { s: string }).s}"]`;
  return no(`a scope found by ${l.by}`);
}

const attrCss = (attr: string, t: Text) => (t.re ? no(`a ${attr} pattern`) : `[${attr}=${JSON.stringify(t.s)}]`);

/** the target of an action: positional text and keyword options */
function actionTarget(l: Loc): { pos?: Arg; opts: [string, Arg][] } {
  const opts: [string, Arg][] = [];
  let pos: Arg | undefined;
  if (l.hasText) return no('filter({ hasText }) on the element acted on');
  if (l.last) return no('last() on the element acted on');
  const v = l.value!;
  switch (l.by) {
    case 'role':
      if (l.states) return no('a state in getByRole on the element acted on');
      if (l.name) pos = nameArg(l.name, false);
      opts.push(['role', (v as { s: string }).s]);
      break;
    case 'label': case 'text': case 'placeholder': case 'title':
      pos = nameArg(v, false);
      if (l.by === 'label' && l.scope) {
        // the field's label inside a scope goes through the in-page locator, which takes label=
        opts.push(['label', pos]);
        pos = undefined;
      }
      break;
    case 'testid': opts.push(['testid', nameArg(v, false)]); break;
    case 'css': opts.push(['css', (v as { s: string }).s]); break;
    case 'alt': opts.push(['css', attrCss('alt', v)]); break;
  }
  if (l.exact && pos !== undefined) opts.push(['exact', 1]);
  if (l.nth !== undefined) opts.push(['nth', l.nth]);
  if (l.scope) opts.push(['in', scopeOf(l.scope)]);
  return { pos, opts };
}

/** the locator part of an expect(…): positional text for plain text, keywords for the rest */
function expectTarget(l: Loc): { pos?: string; opts: [string, Arg][]; plainText: boolean } {
  const opts: [string, Arg][] = [];
  const v = l.value!;
  const scope = () => (l.scope ? opts.push(['in', scopeOf(l.scope)]) : undefined);
  const pick = () => {
    if (l.nth !== undefined) opts.push(['nth', l.nth]);
    else if (l.last) opts.push(['last', 1]);
  };
  if (l.by === 'text') {
    if (l.hasText) return no('filter({ hasText }) on getByText');
    const plain = v.re ? (v.flags.replace(/[gimsuy]/g, '') === '' ? reLiteral(v.src) : undefined) : v.s;
    if (plain !== undefined) {
      // first()/last() on text only keep Playwright's strict mode quiet: agentsurf's expect holds when one visible match does
      if (l.exact) opts.push(['exact', 1]);
      scope();
      return { pos: plain, opts, plainText: !l.exact };
    }
    if (l.scope) return no('a text pattern inside a scope');
    const r = v as { src: string; flags: string };
    opts.push(['css', 'body'], ['text', `/${r.src}/${r.flags.replace(/[gy]/g, '')}`]);
    return { opts, plainText: false };
  }
  if (l.by === 'role') {
    const role = (v as { s: string }).s;
    opts.push(['role', role]);
    if (l.hasText) {
      if (l.name || l.states || l.nth !== undefined || l.last) return no('filter({ hasText }) with other options');
      // a row that has the text: the text inside rows
      const t = nameArg(l.hasText, false);
      opts.length = 0;
      opts.push(['in', l.scope ? no('a scope inside a scope') : role]);
      return { pos: t, opts, plainText: true };
    }
    if (l.name) opts.push(['name', nameArg(l.name, true)]);
    if (l.exact) opts.push(['exact', 1]);
    if (l.level !== undefined) opts.push(['level', l.level]);
    for (const [k, on] of Object.entries(l.states ?? {})) opts.push([k, on ? 1 : 0]);
    scope();
    pick();
    // expect(role='heading', name='Today', level=1) reads as expect('Today', role='heading', level=1)
    if (role === 'heading' && l.name && !l.exact && !l.scope && opts.length <= 3 && !opts.some(([k]) => k === 'nth' || k === 'last')) {
      return { pos: opts[1][1] as string, opts: opts.filter(([k]) => k !== 'name'), plainText: false };
    }
    return { opts, plainText: false };
  }
  if (l.hasText) return no(`filter({ hasText }) on a ${l.by} locator`);
  switch (l.by) {
    case 'label': opts.push(['label', nameArg(v, true)]); break;
    case 'testid': opts.push(['testid', nameArg(v, false)]); break;
    case 'css': opts.push(['css', (v as { s: string }).s]); break;
    case 'placeholder': opts.push(['css', attrCss('placeholder', v)]); break;
    case 'title': opts.push(['css', attrCss('title', v)]); break;
    case 'alt': opts.push(['css', attrCss('alt', v)]); break;
  }
  if (l.exact) opts.push(['exact', 1]);
  scope();
  pick();
  return { opts, plainText: false };
}

// Compile only a constant pattern, never evaluate a spec expression or run the regex.
function pattern(src: string, flags: string): Extract<Val, { k: 're' }> {
  if (/[^imsu]/.test(flags)) return no('unsupported regex flags');
  try {
    const re = new RegExp(src, flags);
    return { k: 're', src: re.source, flags: re.flags };
  } catch {
    return no('invalid regular expression');
  }
}

function regexArg(v: { src: string; flags: string }): string {
  const re = pattern(v.src, v.flags);
  return `/${re.src}/${re.flags}`;
}

function urlOption(v: Val): [string, string] {
  return v.k === 're' ? ['url_regex', regexArg(v)] : ['url', str(v, 'a URL').replace(/\*\*/g, '*')];
}

// ───────────────────────────── translation ─────────────────────────────

type Line = { k: 'step' | 'todo' | 'note'; text: string };

interface TestMeta {
  skip?: boolean;
  timeoutS?: number;
  lines: Line[];
}

const PAGE_FIXTURES = new Set(['page']);
const OPAQUE_FIXTURES: Record<string, string> = {
  context: 'the browser context',
  browser: 'the browser',
  request: 'the API request fixture',
  browserName: 'browserName',
  testInfo: 'testInfo',
  playwright: 'playwright',
};

function bindPattern(p: Pat, v: Val | undefined, env: Env, why: string): void {
  switch (p.t) {
    case 'pid':
      env.set(p.name, v ?? { k: 'opaque', why });
      return;
    case 'pdef':
      return bindPattern(p.pat, v ?? { k: 'opaque', why }, env, why);
    case 'parr':
      p.items.forEach((x, i) => x && bindPattern(x, v?.k === 'arr' ? v.items[i] : undefined, env, why));
      return;
    case 'pobj':
      for (const { key, value } of p.props) bindPattern(value, v?.k === 'obj' ? v.props[key] : undefined, env, why);
  }
}

/** the env of a test function: `({ page, world, baseURL }) => …` */
function fixtureEnv(fn: Extract<Node, { t: 'fn' }>, outer: Env): Env {
  const env = new Map(outer);
  const p = fn.params[0];
  if (p?.t === 'pobj') {
    for (const { key, value } of p.props) {
      const name = value.t === 'pid' ? value.name : value.t === 'pdef' && value.pat.t === 'pid' ? value.pat.name : undefined;
      let v: Val;
      if (PAGE_FIXTURES.has(key)) v = { k: 'page' };
      else if (key === 'baseURL') v = { k: 'str', v: '${base}' };
      else if (OPAQUE_FIXTURES[key]) v = { k: 'opaque', why: OPAQUE_FIXTURES[key] };
      else v = { k: 'fixture', name: key };
      if (name) env.set(name, v);
      else bindPattern(value, undefined, env, `fixture ${key}`);
    }
  }
  for (const q of fn.params.slice(1)) bindPattern(q, { k: 'opaque', why: 'testInfo' }, env, 'testInfo');
  return env;
}

class Translator {
  ctx: Ctx;
  mod: Module;
  /** helpers being written out, innermost last (a helper that calls itself is not followed) */
  depth: number;
  /** inside a helper: what its `return` gave */
  ret?: Val;
  constructor(ctx: Ctx, mod: Module, depth = 0) {
    this.ctx = ctx;
    this.mod = mod;
    this.depth = depth;
  }

  src(x: { s: number; e: number }): string {
    return this.ctx.src.slice(x.s, x.e).replace(/\s+/g, ' ').trim();
  }

  todo(x: { s: number; e: number }): Line {
    return { k: 'todo', text: `# TODO: ${this.src(x)}` };
  }

  /** the body of a test, hook or test.step: statements → lines */
  body(stmts: Stmt[], env: Env, meta: TestMeta): void {
    for (const st of stmts) this.stmt(st, env, meta);
  }

  stmt(st: Stmt, env: Env, meta: TestMeta): void {
    const out = meta.lines;
    switch (st.t) {
      case 'ignore': return;
      case 'bad': out.push(this.todo(st)); return;
      case 'block': return this.body(st.body, new Map(env), meta);
      case 'import': return bindImport(st, env, this.ctx);
      case 'fndecl': return void env.set(st.name, { k: 'helper', name: st.name, fn: st.fn, mod: this.mod });
      case 'ret': {
        if (!this.depth) return void out.push(this.todo(st));
        // the value a helper gives back: a step (return page.goto(…)) or a value
        const e = st.arg?.t === 'await' ? st.arg.arg : st.arg;
        if (!e) return;
        if (e.t === 'call') {
          const before = out.length;
          try {
            const lines = this.call(e, env, meta);
            if (lines) return void out.push(...lines);
          } catch (err) {
            if (!(err instanceof Unsupported)) throw err;
            out.length = before;
          }
        }
        try {
          this.ret = evalNode(e, env, this.ctx);
        } catch (err) {
          if (!(err instanceof Unsupported)) throw err;
          this.ret = { k: 'opaque', why: `what ${this.src(st)} gives` };
        }
        return;
      }
      case 'decl': {
        for (const d of st.decls) {
          if (!d.init) {
            bindPattern(d.pat, undefined, env, 'declared without a value');
            continue;
          }
          const init = d.init.t === 'await' ? d.init.arg : d.init;
          if (init.t === 'fn' && d.pat.t === 'pid') {
            env.set(d.pat.name, { k: 'helper', name: d.pat.name, fn: init, mod: this.mod });
            continue;
          }
          // const errors = watchErrors(page) / const mail = await newestMail(baseURL, email)
          const hc = init.t === 'call' ? this.helperCall(init, env) : undefined;
          if (hc) {
            out.push(...hc.lines);
            bindPattern(d.pat, hc.value, env, `the value of ${this.src(d.init)}`);
            continue;
          }
          // const response = await page.goto('/'): the step is kept, the value is not
          if (init.t === 'call') {
            const before = out.length;
            try {
              const lines = this.call(init, env, meta);
              if (lines) {
                out.push(...lines);
                bindPattern(d.pat, undefined, env, `the value of ${this.src(d.init)}`);
                continue;
              }
            } catch (e) {
              if (!(e instanceof Unsupported)) throw e;
              out.length = before;
            }
          }
          try {
            bindPattern(d.pat, evalNode(d.init, env, this.ctx), env, '');
          } catch (e) {
            if (!(e instanceof Unsupported)) throw e;
            // const email = `parent-${Date.now()}@x.test`: a text agentsurf cannot compute; the steps that use it say
            // ${email}, and the one TODO line says what has to set it
            const isText = (x: Node): boolean => x.t === 'tpl' || x.t === 'str' || (x.t === 'bin' && x.op === '+' && (isText(x.l) || isText(x.r)));
            if (d.pat.t === 'pid' && isText(init) && !env.has(d.pat.name)) {
              env.set(d.pat.name, { k: 'var', name: d.pat.name, num: false });
              out.push({ k: 'todo', text: `${this.todo(st).text}  (the steps below use \${${d.pat.name}}: a # setup: line or exec('…', as='${d.pat.name}') sets it)` });
              continue;
            }
            bindPattern(d.pat, undefined, env, `${this.src(st).slice(0, 80)} was not converted`);
            out.push(this.todo(st));
          }
        }
        return;
      }
      case 'for': {
        let items: Val[];
        try {
          const it = evalNode(st.iter, env, this.ctx);
          if (it.k !== 'arr') return void out.push(this.todo(st));
          items = it.items;
        } catch (e) {
          if (!(e instanceof Unsupported)) throw e;
          return void out.push(this.todo(st));
        }
        // a loop inside a test runs its body once per value: written out, one copy per value; a statement that
        // was not converted is a TODO line once, in the first copy
        const seen = new Map<string, { line: Line; n: number }>();
        items.forEach((v, i) => {
          const inner = new Map(env);
          bindPattern(st.pat, v, inner, 'loop value');
          const sub: TestMeta = { lines: [] };
          this.body(st.body, inner, sub);
          for (const l of sub.lines) {
            // a note about a statement (# (…)) is written once too, a step every time
            if (l.k === 'note' && l.text.startsWith('# (') && i > 0 && out.some((x) => x.text === l.text)) continue;
            const first = l.k === 'todo' ? seen.get(l.text) : undefined;
            if (first && i > 0) {
              first.n++;
              continue;
            }
            if (l.k === 'todo') {
              const line = { ...l };
              seen.set(l.text, { line, n: 1 });
              out.push(line);
            } else out.push(l);
          }
          if (sub.skip) meta.skip = true;
          if (sub.timeoutS) meta.timeoutS = sub.timeoutS;
        });
        for (const { line, n } of seen.values()) if (n > 1) line.text += `  (inside a loop: once for each of its ${n} values)`;
        return;
      }
      case 'expr': {
        const e = st.e2.t === 'await' ? st.e2.arg : st.e2;
        if (e.t === 'assign') {
          const rec = this.record(e, env);
          if (rec) return void out.push(...rec);
        }
        if (e.t === 'call') {
          const hc = this.helperCall(e, env);
          if (hc) return void out.push(...hc.lines);
          try {
            const lines = this.call(e, env, meta);
            if (lines) {
              out.push(...lines);
              return;
            }
          } catch (err) {
            if (!(err instanceof Unsupported)) throw err;
          }
        }
        out.push(this.todo(st));
        return;
      }
    }
  }

  /** one call statement as lines; undefined (or Unsupported) when it is not something agentsurf has */
  call(n: Extract<Node, { t: 'call' }>, env: Env, meta: TestMeta): Line[] | undefined {
    const c = n.callee;
    if (c.t === 'id' && this.ctx.navigationWrappers.has(c.name)) {
      if (n.args.length !== 2 || evalNode(n.args[0], env, this.ctx).k !== 'page') return no('a navigation wrapper');
      const url = evalNode(n.args[1], env, this.ctx);
      if (url.k !== 'str' && !(url.k === 'var' && !url.num)) return no('a route');
      return [{ k: 'step', text: step('open', [str(url)]) }];
    }
    if (c.t !== 'member') return undefined;
    const S = (text: string): Line[] => [{ k: 'step', text }];
    const N = (text: string): Line[] => [{ k: 'note', text }];
    // test.step('name', async () => { … })
    const head = c.obj.t === 'id' ? env.get(c.obj.name) : undefined;
    if (head?.k === 'test') {
      if (c.prop === 'step') {
        const title = str(evalNode(n.args[0], env, this.ctx), 'a step title');
        const fn = n.args[1];
        if (fn?.t !== 'fn' || !Array.isArray(fn.body)) return no('test.step without a function body');
        const sub: TestMeta = { lines: [] };
        this.body(fn.body, new Map(env), sub);
        return [{ k: 'note', text: `# step: ${title}` }, ...sub.lines];
      }
      if ((c.prop === 'skip' || c.prop === 'fixme') && n.args.length === 0) {
        meta.skip = true;
        return [];
      }
      if (c.prop === 'setTimeout' && n.args[0]) {
        const v = evalNode(n.args[0], env, this.ctx);
        if (v.k !== 'num') return no('timeout');
        meta.timeoutS = Math.ceil(v.v / 1000);
        return [];
      }
      if (c.prop === 'slow' && n.args.length === 0) return N('# (test.slow(): give it more time with # timeout: if it needs it)');
      return undefined;
    }
    // expect(…).matcher(…)
    const ex = this.expectCall(n, env);
    if (ex) return ex.startsWith('#') ? N(ex) : S(ex);

    const recv = evalNode(c.obj, env, this.ctx);
    const args = () => n.args.map((a) => (a.t === 'spread' ? no('spread') : evalNode(a, env, this.ctx)));
    const p = c.prop;
    if (recv.k === 'keyboard') {
      const a = args();
      if (p === 'press') return S(step('press', [str(a[0], 'a key')]));
      return undefined;
    }
    if (recv.k === 'page') {
      const a = args();
      const opts = (i: number) => {
        const o = a[i];
        if (!o) return {} as Record<string, Val>;
        if (o.k !== 'obj' || o.spreads) return no('options');
        return o.props;
      };
      switch (p) {
        case 'goto': {
          const o = opts(1);
          for (const k of Object.keys(o)) if (k !== 'waitUntil' && k !== 'timeout') no(`goto option ${k}`);
          return S(step('open', [str(a[0], 'a URL')]));
        }
        case 'reload': return S('reload()');
        case 'goBack': return S('back()');
        case 'goForward': return S('forward()');
        case 'setViewportSize': {
          const o = opts(0);
          return S(step('emulate', [argOf(o.width ?? no('width')), argOf(o.height ?? no('height'))]));
        }
        case 'emulateMedia': {
          const o = opts(0);
          const e: [string, Arg][] = [];
          for (const [k, v] of Object.entries(o)) {
            if (k === 'colorScheme' && v.k === 'str') e.push(['dark', v.v === 'dark' ? 1 : 0]);
            else if (k === 'reducedMotion' && v.k === 'str') e.push(['motion', v.v]);
            else if (k === 'forcedColors' && v.k === 'str') e.push(['forced_colors', v.v === 'active' ? 1 : 0]);
            else no(`emulateMedia ${k}`);
          }
          return S(step('emulate', [], e));
        }
        case 'waitForURL': return S(step('expect', [], [urlOption(a[0] ?? no('a URL'))]));
        case 'waitForSelector': {
          const loc = selectorLoc(str(a[0], 'a selector'));
          const o = opts(1);
          const hidden = o.state?.k === 'str' && (o.state.v === 'hidden' || o.state.v === 'detached');
          const t = expectTarget(loc);
          if (hidden) return t.plainText ? S(step('expect', [], [['not', t.pos!], ...t.opts])) : S(step('expect', t.pos !== undefined ? [t.pos] : [], [...t.opts, ['hidden', 1]]));
          return S(step('expect', t.pos !== undefined ? [t.pos] : [], t.opts));
        }
        case 'waitForLoadState': case 'waitForTimeout': case 'pause':
          return N(`# (${this.src(n)}: not needed, agentsurf steps wait for what they need)`);
        case 'screenshot': {
          const o = opts(0);
          return S(step('shot', [], [...(o.fullPage?.k === 'bool' && o.fullPage.v ? [['full', 1] as [string, Arg]] : []), ['save', 1]]));
        }
        case 'on': case 'once': {
          // page.on('dialog', (d) => d.accept()) → dialog('accept')
          const ev = a[0];
          const fn = n.args[1];
          if (ev?.k !== 'str' || ev.v !== 'dialog' || fn?.t !== 'fn') return undefined;
          const body = Array.isArray(fn.body) ? (fn.body.length === 1 && fn.body[0].t === 'expr' ? fn.body[0].e2 : undefined) : fn.body;
          const call = body?.t === 'await' ? body.arg : body;
          if (call?.t === 'call' && call.callee.t === 'member' && (call.callee.prop === 'accept' || call.callee.prop === 'dismiss')) {
            const text = call.args[0] ? str(evalNode(call.args[0], env, this.ctx)) : undefined;
            return S(step('dialog', [call.callee.prop, ...(text !== undefined ? [text] : [])]));
          }
          return undefined;
        }
        case 'click': case 'dblclick': case 'fill': case 'check': case 'uncheck': case 'hover': case 'selectOption': case 'press': case 'setInputFiles': case 'type': {
          // page.click('#save'): the old selector-first API
          const loc = selectorLoc(str(a[0], 'a selector'));
          return this.action(p, loc, a.slice(1), n);
        }
      }
      return undefined;
    }
    if (recv.k === 'loc') return this.action(p, recv.loc, args(), n);
    return undefined;
  }

  /**
   * A call to a helper (the spec's own function or one it imports): an error watcher is a value expect() reads, a
   * Mailpit reader is mail(...), any other helper is written out in place when every statement of it converts.
   * Undefined when it is none of these (the call stays a TODO line).
   */
  helperCall(n: Extract<Node, { t: 'call' }>, env: Env): { lines: Line[]; value?: Val } | undefined {
    if (n.callee.t !== 'id') return undefined;
    const h = env.get(n.callee.name);
    if (this.ctx.navigationWrappers.has(n.callee.name) || h?.k !== 'helper' || this.depth > 4) return undefined;
    const args = n.args.map((a): Val => {
      try {
        return a.t === 'spread' ? { k: 'opaque', why: 'spread' } : evalNode(a, env, this.ctx);
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        return { k: 'opaque', why: e.message };
      }
    });
    const fn = h.fn;
    const params = fn.params.map((p) => (p.t === 'pid' ? p.name : p.t === 'pdef' && p.pat.t === 'pid' ? p.pat.name : undefined));
    const stmts: Stmt[] = Array.isArray(fn.body) ? fn.body : [{ t: 'ret', arg: fn.body, s: fn.body.s, e: fn.body.e }];
    const text = h.mod.src.slice(fn.s, fn.e);

    // an error watcher: page.on('console' | 'pageerror' | 'response' | 'requestfailed', …) and the list returned
    const events = new Set<string>();
    for (const st of stmts) {
      const e = st.t === 'expr' ? (st.e2.t === 'await' ? st.e2.arg : st.e2) : undefined;
      if (e?.t === 'call' && e.callee.t === 'member' && (e.callee.prop === 'on' || e.callee.prop === 'once') && e.callee.obj.t === 'id' && e.args[0]?.t === 'str') {
        const i = params.indexOf(e.callee.obj.name);
        if (i >= 0 && args[i]?.k === 'page') events.add(e.args[0].v);
      }
    }
    const last = stmts[stmts.length - 1];
    if (events.size && [...events].every((x) => ['console', 'pageerror', 'response', 'requestfailed'].includes(x)) && last?.t === 'ret' && last.arg?.t === 'id') {
      return { lines: [], value: { k: 'errlog', console: events.has('console') || events.has('pageerror'), requests: events.has('response') || events.has('requestfailed') } };
    }

    // a Mailpit reader: fetch(`${baseURL}/mailpit/api/v1/search?…`) for the newest message to an address
    const api = /\$\{\s*(\w+)\s*\}([^`$\s]*?)\/api\/v1\/(?:search|messages?)\b/.exec(text);
    if (api) {
      const bi = params.indexOf(api[1]);
      const rest = params.map((p, i) => i).filter((i) => i !== bi && params[i] !== undefined);
      if (bi < 0 || rest.length !== 1) return undefined;
      let base: string, to: string;
      try {
        base = str(args[bi] ?? no('the mail address')) + api[2];
        to = str(args[rest[0]] ?? no('the address'));
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        return undefined;
      }
      const t = /\btimeout\s*:\s*([\d_]+)/.exec(text);
      const opts: [string, Arg][] = [['to', to]];
      if (t) opts.push(['wait', Math.ceil(Number(t[1].replace(/_/g, '')) / 1000)]);
      opts.push(['api', base]);
      const line: Line = { k: 'step', text: step('mail', [], opts) };
      return { lines: [line], value: { k: 'mail', line, opts } };
    }

    // any other helper: written out with its arguments, if all of it converts
    const inner: Env = new Map(h.mod.env);
    fn.params.forEach((p, i) => {
      let v: Val | undefined = args[i];
      if (v === undefined && p.t === 'pdef') {
        try {
          v = evalNode(p.def, inner, this.ctx);
        } catch (e) {
          if (!(e instanceof Unsupported)) throw e;
        }
      }
      bindPattern(p.t === 'pdef' ? p.pat : p, v, inner, `argument ${i + 1} of ${h.name}()`);
    });
    const sub = new Translator({ ...this.ctx, src: h.mod.src, file: h.mod.file }, h.mod, this.depth + 1);
    const meta: TestMeta = { lines: [] };
    sub.body(stmts, inner, meta);
    if (meta.lines.some((l) => l.k === 'todo') || meta.skip || meta.timeoutS) return undefined;
    const lines = meta.lines.filter((l) => l.k === 'step').length ? [{ k: 'note' as const, text: `# from ${n.callee.name}()` }, ...meta.lines] : meta.lines;
    return { lines, value: sub.ret };
  }

  /** menus[path] = await page.locator('nav a').allInnerTexts(): the text kept to compare is expect(same='menus', of='nav a') */
  record(e: Extract<Node, { t: 'assign' }>, env: Env): Line[] | undefined {
    const t = e.target;
    if (e.op !== '=' || (t.t !== 'index' && t.t !== 'member') || t.obj.t !== 'id') return undefined;
    const holder = env.get(t.obj.name);
    if (holder?.k !== 'obj') return undefined;
    const v = e.value.t === 'await' ? e.value.arg : e.value;
    if (v.t !== 'call' || v.callee.t !== 'member' || !['allInnerTexts', 'allTextContents', 'innerText', 'textContent'].includes(v.callee.prop) || v.args.length) return undefined;
    let loc: Val;
    try {
      loc = evalNode(v.callee.obj, env, this.ctx);
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      return undefined;
    }
    if (loc.k !== 'loc' || loc.loc.by !== 'css' || loc.loc.scope || loc.loc.nth !== undefined || loc.loc.last || loc.loc.hasText) return undefined;
    holder.same = t.obj.name;
    return [{ k: 'step', text: step('expect', [], [['same', t.obj.name], ['of', (loc.loc.value as { s: string }).s]]) }];
  }

  action(p: string, loc: Loc, a: Val[], n: Node): Line[] | undefined {
    const S = (text: string): Line[] => [{ k: 'step', text }];
    const valued = ['fill', 'pressSequentially', 'type', 'clear', 'selectOption', 'setInputFiles', 'press'].includes(p);
    if (valued && loc.by === 'role' && !loc.name) return no(`${p}() on a role without a name`);
    // a control answers to its test id as plain text: fill('qty', '2') (testid= takes no value)
    const t = valued && loc.by === 'testid' && !loc.scope ? { ...actionTarget({ ...loc, by: 'text' }), opts: actionTarget(loc).opts.filter(([k]) => k !== 'testid') } : actionTarget(loc);
    const target: Arg[] = t.pos !== undefined ? [t.pos] : [];
    const opts = (i: number) => {
      const o = a[i];
      if (!o) return {} as Record<string, Val>;
      if (o.k !== 'obj' || o.spreads) return no('options');
      return o.props;
    };
    const plainOpts = (o: Record<string, Val>, allow: string[] = []) => {
      for (const k of Object.keys(o)) if (!['timeout', 'noWaitAfter', 'force', ...allow].includes(k)) no(`option ${k}`);
    };
    // fill(label=…, 'value') is how a keyword target takes its value; with a positional target the value is second
    const withValue = (verb: string, value: Arg) => S(step(verb, [...target, value], t.opts));
    switch (p) {
      case 'click': case 'dblclick': {
        const o = opts(0);
        plainOpts(o, ['button', 'clickCount']);
        const extra: [string, Arg][] = [];
        if (p === 'dblclick' || (o.clickCount?.k === 'num' && o.clickCount.v === 2)) extra.push(['double', 1]);
        if (o.button?.k === 'str' && o.button.v !== 'left') extra.push(['button', o.button.v]);
        return S(step('click', target, [...t.opts, ...extra]));
      }
      case 'fill': case 'pressSequentially': case 'type':
        plainOpts(opts(1), ['delay']);
        return withValue('fill', argOf(a[0] ?? no('a value')));
      case 'clear':
        plainOpts(opts(0));
        return withValue('fill', '');
      case 'check': case 'uncheck':
        plainOpts(opts(0));
        return S(step(p, target, t.opts));
      case 'setChecked': {
        const v = a[0];
        if (v?.k !== 'bool') return no('setChecked of a value');
        plainOpts(opts(1));
        return S(step(v.v ? 'check' : 'uncheck', target, t.opts));
      }
      case 'hover':
        plainOpts(opts(0));
        return S(step('hover', target, t.opts));
      case 'selectOption': {
        let v = a[0] ?? no('an option');
        if (v.k === 'arr') v = v.items.length === 1 ? v.items[0] : no('several options');
        if (v.k === 'obj') v = v.props.label ?? v.props.value ?? no('an option by index');
        plainOpts(opts(1));
        return withValue('select', argOf(v, 'an option'));
      }
      case 'press': {
        plainOpts(opts(1), ['delay']);
        if (t.pos === undefined) return no('press() on a keyword target');
        return S(step('press', [str(a[0] ?? no('a key'), 'a key'), t.pos], t.opts));
      }
      case 'setInputFiles': {
        let v = a[0] ?? no('a file');
        if (v.k === 'arr') v = v.items.length === 1 ? v.items[0] : no('several files');
        let path = v.k === 'dir' ? v.path : str(v, 'a file path');
        if (isAbsolute(path)) {
          // agentsurf reads upload paths relative to the folder the test runs in
          const r = relative(this.ctx.cwd, path);
          path = r.startsWith('..') ? path : r;
        }
        plainOpts(opts(1));
        return withValue('upload', path);
      }
    }
    void n;
    return no(`${p}()`);
  }

  /** expect(x).not?.matcher(args) / expect.soft(x)… as an agentsurf expect step; undefined if n is not an expect */
  expectCall(n: Extract<Node, { t: 'call' }>, env: Env): string | undefined {
    const c = n.callee;
    if (c.t !== 'member') return undefined;
    let obj = c.obj;
    let negate = false;
    if (obj.t === 'member' && obj.prop === 'not') {
      negate = true;
      obj = obj.obj;
    }
    if (obj.t !== 'call') return undefined;
    const ef = obj.callee;
    let soft = false;
    let isExpect = false;
    if (ef.t === 'id' && env.get(ef.name)?.k === 'expect') isExpect = true;
    else if (ef.t === 'member' && ef.prop === 'soft' && ef.obj.t === 'id' && env.get(ef.obj.name)?.k === 'expect') {
      isExpect = true;
      soft = true;
    }
    if (!isExpect) return undefined;
    if (obj.args[0]?.t === 'call' && obj.args[0].callee.t === 'member' && obj.args[0].callee.prop === 'poll') return no('expect.poll');
    const m = c.prop;
    // expect(menus[path]).toEqual(menus[PAGES[0]]): what expect(same='menus') recorded, compared
    const sn = obj.args[0];
    if ((sn?.t === 'index' || sn?.t === 'member') && sn.obj.t === 'id') {
      const holder = env.get(sn.obj.name);
      if (holder?.k === 'obj' && holder.same && !negate && ['toEqual', 'toStrictEqual'].includes(m)) {
        return `# (${this.src(n)}: expect(same='${holder.same}') above compares them, over every test of the run that records '${holder.same}')`;
      }
    }
    // Recognize just the horizontal overflow expression, including its parameter bindings.
    // Other evaluate callbacks must remain visible as TODOs.
    if (m === 'toBeLessThanOrEqual' && !negate && sn?.t === 'await' && sn.arg.t === 'call') {
      const { callee, args } = sn.arg;
      const fn = args[0];
      if (callee.t !== 'member' || callee.prop !== 'evaluate' || args.length !== 1 || fn?.t !== 'fn' ||
          fn.params.length !== 1 || fn.params[0].t !== 'pid' || n.args.length !== 1) return no('an evaluated value');
      const param = fn.params[0].name;
      const body = Array.isArray(fn.body) ? fn.body.length === 1 && fn.body[0].t === 'ret' ? fn.body[0].arg : undefined : fn.body;
      const width = (x: Node, prop: string) => x.t === 'member' && x.obj.t === 'id' && x.obj.name === param && x.prop === prop;
      if (body?.t !== 'bin' || body.op !== '-' || !width(body.l, 'scrollWidth') || !width(body.r, 'clientWidth')) return no('a different measurement');
      const target = evalNode(callee.obj, env, this.ctx);
      const limit = evalNode(n.args[0], env, this.ctx);
      if (target.k !== 'loc' || limit.k !== 'num' || !Number.isSafeInteger(limit.v) || limit.v < 0) return no('an overflow threshold');
      const t = expectTarget(target.loc);
      if (t.plainText || target.loc.by === 'text' || target.loc.hasText) return no('overflow on a text match');
      const opts: [string, Arg][] = [...t.opts, ['overflow_px', limit.v]];
      if (soft) opts.push(['soft', 1]);
      return step('expect', t.pos === undefined ? [] : [t.pos], opts);
    }
    const subject = evalNode(obj.args[0] ?? no('expect()'), env, this.ctx);
    const a = n.args.map((x) => (x.t === 'spread' ? no('spread') : evalNode(x, env, this.ctx)));
    const tail: [string, Arg][] = [];
    const takeOpts = (o: Val | undefined, allow: string[] = []) => {
      if (!o) return {} as Record<string, Val>;
      if (o.k !== 'obj' || o.spreads) return no('options');
      for (const k of Object.keys(o.props)) if (k !== 'timeout' && !allow.includes(k)) no(`option ${k}`);
      if (o.props.timeout?.k === 'num') tail.push(['timeout', Math.max(1, Math.round(o.props.timeout.v / 100) / 10)]);
      return o.props;
    };
    if (soft) tail.push(['soft', 1]);
    if (subject.k === 'page') {
      switch (m) {
        case 'toHaveURL':
          if (negate) return no('not.toHaveURL');
          takeOpts(a[1]);
          return step('expect', [], [urlOption(a[0] ?? no('a URL')), ...tail]);
        case 'toHaveTitle': {
          if (negate) return no('not.toHaveTitle');
          takeOpts(a[1]);
          const v = a[0] ?? no('a title');
          const title = v.k === 're' ? nameArg({ re: true, src: v.src, flags: v.flags }, false) : str(v);
          return step('expect', [], [['title', title], ...tail]);
        }
        case 'toHaveScreenshot': {
          if (negate) return no('not.toHaveScreenshot');
          const name = a[0]?.k === 'str' ? a[0].v.replace(/\.(png|jpe?g)$/i, '') : a[0] === undefined || a[0].k === 'obj' ? 'page' : no('a screenshot name');
          const o = takeOpts(a[0]?.k === 'obj' ? a[0] : a[1], ['maxDiffPixelRatio', 'fullPage']);
          const extra: [string, Arg][] = [];
          if (o.maxDiffPixelRatio?.k === 'num') extra.push(['threshold', o.maxDiffPixelRatio.v]);
          if (o.fullPage?.k === 'bool' && o.fullPage.v) extra.push(['full', 1]);
          return step('screenshot', [name], [...extra, ...tail.filter(([k]) => k !== 'timeout')]);
        }
      }
      return no(`expect(page).${m}`);
    }
    if (subject.k === 'errlog') {
      // expect(errors).toEqual([]): no console error and no failed request on any page since the watcher started
      const empty = ((m === 'toEqual' || m === 'toStrictEqual') && a[0]?.k === 'arr' && a[0].items.length === 0) || (m === 'toHaveLength' && a[0]?.k === 'num' && a[0].v === 0);
      if (!empty || negate) return no(`${m}() of the errors`);
      return step('expect', [], [...(subject.console ? [['console', 0] as [string, Arg]] : []), ...(subject.requests ? [['requests', 0] as [string, Arg]] : []), ['all', 1], ...tail]);
    }
    if (sn?.t === 'member' && sn.obj.t === 'id' && /^subject$/i.test(sn.prop)) {
      // expect(mail.Subject).toBe('Your code'): mail(…, subject='Your code') waits for a message with that subject
      const mv = env.get(sn.obj.name);
      if (mv?.k === 'mail' && !negate && ['toBe', 'toEqual', 'toContain'].includes(m) && a[0]?.k === 'str' && !mv.opts.some(([k]) => k === 'subject')) {
        mv.opts.splice(1, 0, ['subject', a[0].v]);
        mv.line.text = step('mail', [], mv.opts);
        return `# (${this.src(n)}: subject= on mail(...) above)`;
      }
    }
    if (subject.k !== 'loc') return no('expect() of a value');
    const loc = subject.loc;
    const t = expectTarget(loc);
    const pos = t.pos !== undefined ? [t.pos] : [];
    const out = (opts: [string, Arg][], p: Arg[] = pos) => step('expect', p, [...t.opts, ...opts, ...tail]);
    const state = (k: string, on: boolean) => out([[k, on ? 1 : 0]]);
    const flag = (k: string, v: Val | undefined) => {
      if (v === undefined) return true;
      if (v.k !== 'bool') return no(`${k} of a value`);
      return v.v;
    };
    const hiddenOut = () => (t.plainText ? step('expect', [], [['not', t.pos!], ...t.opts, ...tail]) : out([['hidden', 1]]));
    const needsElement = () => {
      if (t.plainText) return no(`${m} on getByText (use the element's role or label)`);
    };
    switch (m) {
      case 'toBeVisible': {
        const o = takeOpts(a[0], ['visible']);
        const vis = flag('visible', o.visible) !== negate;
        return vis ? out([]) : hiddenOut();
      }
      case 'toBeHidden':
        takeOpts(a[0]);
        return negate ? out([]) : hiddenOut();
      case 'toHaveCount': {
        takeOpts(a[1]);
        const nv = a[0];
        if (nv?.k !== 'num' || negate) return no('toHaveCount of a value');
        if (t.plainText && nv.v === 0) return hiddenOut();
        return out([['n', nv.v]]);
      }
      case 'toHaveText': case 'toContainText': {
        if (negate) return no(`not.${m}`);
        needsElement();
        takeOpts(a[1], ['useInnerText', 'ignoreCase']);
        const v = a[0] ?? no('a text');
        if (v.k === 'arr') return no(`${m} with a list`);
        const text = v.k === 're' ? `/${v.src}/${v.flags.replace(/[gy]/g, '')}` : str(v);
        return out([['text', text]]);
      }
      case 'toHaveValue': {
        if (negate) return no('not.toHaveValue');
        needsElement();
        takeOpts(a[1]);
        const v = a[0] ?? no('a value');
        return out([['value', v.k === 're' ? `/${v.src}/${v.flags.replace(/[gy]/g, '')}` : str(v)]]);
      }
      case 'toBeChecked': {
        needsElement();
        const o = takeOpts(a[0], ['checked']);
        return state('checked', flag('checked', o.checked) !== negate);
      }
      case 'toBeDisabled':
        needsElement();
        takeOpts(a[0]);
        return state(negate ? 'enabled' : 'disabled', true);
      case 'toBeEnabled': {
        needsElement();
        const o = takeOpts(a[0], ['enabled']);
        return state(flag('enabled', o.enabled) !== negate ? 'enabled' : 'disabled', true);
      }
      case 'toBeFocused':
        needsElement();
        takeOpts(a[0]);
        return state('focused', !negate);
      case 'toBeEmpty':
        needsElement();
        if (negate) return no('not.toBeEmpty');
        takeOpts(a[0]);
        return state('empty', true);
      case 'toHaveAttribute': {
        needsElement();
        if (negate) return no('not.toHaveAttribute');
        const k = str(a[0] ?? no('an attribute'));
        const v = a[1];
        if (v && v.k === 'obj') {
          takeOpts(v);
          return out([['attr', k]]);
        }
        takeOpts(a[2]);
        if (v?.k === 're') return no('toHaveAttribute with a pattern');
        return out([['attr', v === undefined ? k : `${k}=${str(v)}`]]);
      }
    }
    return no(`${m}()`);
  }
}

// ───────────────────────────── tests and hooks ─────────────────────────────

interface Use {
  base?: string;
  profile?: string;
  /** steps put at the start of each test: emulate(...), headers(...) */
  steps: string[];
  todos: string[];
}

interface Scope {
  titles: string[];
  before: { fn: Extract<Node, { t: 'fn' }>; env: Env }[];
  after: { fn: Extract<Node, { t: 'fn' }>; env: Env }[];
  use: Use;
  each: { name: string; values: string[] }[];
  skip?: boolean;
  env: Env;
}

export interface ConvertResult {
  /** the .aw file */
  text: string;
  tests: number;
  steps: number;
  todos: number;
}

const RUNNER_KEYS = new Set(['trace', 'video', 'screenshot', 'headless', 'launchOptions', 'channel', 'actionTimeout', 'navigationTimeout', 'browserName', 'connectOptions', 'contextOptions', 'serviceWorkers', 'acceptDownloads', 'bypassCSP']);

class Converter {
  ctx: Ctx;
  tr: Translator;
  head: Line[] = [];
  blocks: { head: Line[]; body: Line[] }[] = [];
  fileUse: Use = { steps: [], todos: [] };
  /** worker-scoped fixtures with a # setup: line: run once per file */
  fileSetup = new Set<string>();
  constructor(ctx: Ctx, mod: Module) {
    this.ctx = ctx;
    this.tr = new Translator(ctx, mod);
  }

  src(x: { s: number; e: number }) {
    return this.tr.src(x);
  }

  /** test.use({...}) into a Use */
  use(obj: Extract<Node, { t: 'obj' }>, env: Env, into: Use): void {
    const emu: [string, Arg][] = [];
    let size: Arg[] = [];
    let device: string | undefined;
    const headers: string[] = [];
    for (const p of obj.props) {
      const todo = () => into.todos.push(`# TODO: test.use({ ${p.spread ? '...' : p.key + ': '}${this.src(p.value)} })`);
      try {
        if (p.spread) {
          // ...devices['iPhone 13']
          const v = p.value;
          if (v.t === 'index' && v.obj.t === 'id' && v.obj.name === 'devices') {
            device = str(evalNode(v.index, env, this.ctx), 'a device');
            continue;
          }
          todo();
          continue;
        }
        if (RUNNER_KEYS.has(p.key)) continue;
        const v = evalNode(p.value, env, this.ctx);
        switch (p.key) {
          case 'baseURL': into.base = str(v); break;
          case 'storageState':
            if (v.k === 'str') into.profile = v.v;
            else if (v.k === 'dir') into.profile = relative(this.ctx.cwd, v.path) || v.path;
            else if (v.k === 'obj' && Object.keys(v.props).length === 0 && !v.spreads) into.profile = '';
            else todo();
            break;
          case 'viewport':
            if (v.k === 'obj' && v.props.width && v.props.height) size = [argOf(v.props.width), argOf(v.props.height)];
            else todo();
            break;
          case 'locale': emu.push(['locale', str(v)]); break;
          case 'timezoneId': emu.push(['tz', str(v)]); break;
          case 'colorScheme': emu.push(['dark', str(v) === 'dark' ? 1 : 0]); break;
          case 'reducedMotion': emu.push(['motion', str(v)]); break;
          case 'offline': if (v.k === 'bool') emu.push(['offline', v.v ? 1 : 0]); else todo(); break;
          case 'permissions': if (v.k === 'arr') emu.push(['permissions', v.items.map((x) => str(x)).join(',')]); else todo(); break;
          case 'geolocation': if (v.k === 'obj' && v.props.latitude && v.props.longitude) emu.push(['geo', `${str(v.props.latitude)},${str(v.props.longitude)}`]); else todo(); break;
          case 'extraHTTPHeaders':
            if (v.k === 'obj' && !v.spreads) for (const [k, x] of Object.entries(v.props)) headers.push(`${k}: ${str(x)}`);
            else todo();
            break;
          case 'httpCredentials':
            if (v.k === 'obj' && v.props.username && v.props.password) into.steps.push(step('auth', [str(v.props.username), str(v.props.password)]));
            else todo();
            break;
          default: todo();
        }
      } catch (e) {
        if (!(e instanceof Unsupported)) throw e;
        todo();
      }
    }
    if (device || size.length || emu.length) into.steps.push(step('emulate', device ? [device, ...size] : size, emu));
    if (headers.length) into.steps.push(step('headers', headers));
  }

  /** the statements of the file or of a describe() */
  walk(stmts: Stmt[], scope: Scope): void {
    for (const st of stmts) this.walkOne(st, scope);
  }

  walkOne(st: Stmt, scope: Scope): void {
    const fileTodo = (x: { s: number; e: number }) => this.head.push(this.tr.todo(x));
    switch (st.t) {
      case 'ignore': return;
      case 'bad': case 'ret': return void fileTodo(st);
      case 'block': return this.walk(st.body, { ...scope, env: new Map(scope.env) });
      case 'import': return bindImport(st, scope.env, this.ctx);
      case 'fndecl': return void scope.env.set(st.name, { k: 'helper', name: st.name, fn: st.fn, mod: this.tr.mod });
      case 'decl':
        // a value the tests may not even use: a TODO only where one does
        for (const d of st.decls) declare(d, scope.env, this.ctx, this.tr.mod);
        return;
      case 'for':
        return this.loop(st.pat, st.iter, st.body, scope, st);
      case 'expr': {
        const e = st.e2.t === 'await' ? st.e2.arg : st.e2;
        if (e.t === 'call' && this.testCall(e, scope)) return;
        // ARR.forEach((x) => test(...))
        if (e.t === 'call' && e.callee.t === 'member' && e.callee.prop === 'forEach' && e.args[0]?.t === 'fn') {
          const fn = e.args[0];
          const body = Array.isArray(fn.body) ? fn.body : [{ t: 'expr' as const, e2: fn.body, s: fn.body.s, e: fn.body.e }];
          if (fn.params[0]) return this.loop(fn.params[0], e.callee.obj, body, scope, st);
        }
        return void fileTodo(st);
      }
    }
  }

  /** for (const x of [...]) { test(...) }: `# each:` for plain values, one test per value otherwise */
  loop(pat: Pat, iter: Node, body: Stmt[], scope: Scope, st: { s: number; e: number }): void {
    let items: Val[];
    try {
      const it = evalNode(iter, scope.env, this.ctx);
      if (it.k !== 'arr') return void this.head.push(this.tr.todo(st));
      items = it.items;
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      return void this.head.push(this.tr.todo(st));
    }
    const plain = items.every((v) => (v.k === 'str' && !/[\n]/.test(v.v) && v.v.trim() === v.v && v.v !== '') || v.k === 'num');
    if (pat.t === 'pid' && plain && items.length && !scope.each.some((d) => d.name === pat.name)) {
      const env = new Map(scope.env);
      env.set(pat.name, { k: 'var', name: pat.name, num: items.every((v) => v.k === 'num') });
      this.walk(body, { ...scope, env, each: [...scope.each, { name: pat.name, values: items.map((v) => str(v)) }] });
      return;
    }
    for (const v of items) {
      const env = new Map(scope.env);
      bindPattern(pat, v, env, 'loop value');
      this.walk(body, { ...scope, env });
    }
  }

  /** test(...), test.describe(...), hooks, test.use(...); false when it is none of them */
  testCall(n: Extract<Node, { t: 'call' }>, scope: Scope): boolean {
    // the chain after `test`: test.describe.serial.only → ['describe', 'serial', 'only']
    const chain: string[] = [];
    let c: Node = n.callee;
    while (c.t === 'member') {
      chain.unshift(c.prop);
      c = c.obj;
    }
    if (c.t !== 'id' || scope.env.get(c.name)?.k !== 'test') {
      // describe(...) / it(...) imported on their own are rare in Playwright specs
      return false;
    }
    const mods = chain.filter((x) => x !== 'describe');
    const isDescribe = chain[0] === 'describe';
    const skip = mods.includes('skip') || mods.includes('fixme');
    const env = scope.env;
    const title = (node: Node | undefined) => (node && node.t !== 'fn' ? str(evalNode(node, env, this.ctx), 'a title') : undefined);
    const fnArg = (args: Node[]) => args.find((a): a is Extract<Node, { t: 'fn' }> => a.t === 'fn');
    try {
      if (isDescribe) {
        if (chain[1] === 'configure') {
          this.head.push({ k: 'note', text: `# (${this.src(n)}: agentsurf runs every test on its own)` });
          return true;
        }
        const fn = fnArg(n.args);
        if (!fn || !Array.isArray(fn.body)) return false;
        const t = n.args[0]?.t === 'fn' ? undefined : title(n.args[0]);
        this.walk(fn.body, {
          ...scope,
          titles: t ? [...scope.titles, t] : scope.titles,
          before: [...scope.before],
          after: [...scope.after],
          use: { ...scope.use, steps: [...scope.use.steps], todos: [...scope.use.todos] },
          env: new Map(env),
          skip: scope.skip || skip,
        });
        return true;
      }
      switch (chain[0]) {
        case 'beforeEach': case 'afterEach': {
          const fn = fnArg(n.args);
          if (!fn) return false;
          (chain[0] === 'beforeEach' ? scope.before : scope.after).push({ fn, env });
          return true;
        }
        case 'beforeAll': case 'afterAll':
          this.head.push(this.tr.todo(n));
          return true;
        case 'use': {
          const o = n.args[0];
          if (o?.t !== 'obj') return false;
          // at the top of the file: the file's headers; inside a describe: the tests of that describe
          this.use(o, env, scope.titles.length ? scope.use : this.fileUse);
          return true;
        }
        case 'step': case 'expect': case 'info': case 'setTimeout': case 'slow':
          return false;
      }
      if (chain.length && !chain.every((x) => ['only', 'skip', 'fixme', 'fail', 'slow'].includes(x))) return false;
      // test.skip(condition, 'why') at file or describe level
      if ((chain[0] === 'skip' || chain[0] === 'fixme') && !fnArg(n.args)) {
        if (n.args.length === 0) {
          scope.skip = true;
          return true;
        }
        this.head.push(this.tr.todo(n));
        return true;
      }
      const fn = fnArg(n.args);
      if (!fn || !Array.isArray(fn.body)) return false;
      this.test(title(n.args[0]) ?? 'test', fn, scope, { skip: skip || scope.skip, fail: mods.includes('fail'), src: n });
      return true;
    } catch (e) {
      if (!(e instanceof Unsupported)) throw e;
      return false;
    }
  }

  test(name: string, fn: Extract<Node, { t: 'fn' }>, scope: Scope, o: { skip?: boolean; fail?: boolean; src: Node }): void {
    const meta: TestMeta = { lines: [], skip: o.skip };
    const use = scope.use;
    for (const s of use.steps) meta.lines.push({ k: 'step', text: s });
    for (const h of scope.before) this.tr.body(h.fn.body as Stmt[], fixtureEnv(h.fn, h.env), meta);
    if (o.fail) meta.lines.push({ k: 'todo', text: `# TODO: test.fail: this test is expected to fail in Playwright` });
    this.tr.body(fn.body as Stmt[], fixtureEnv(fn, scope.env), meta);
    for (const h of scope.after) {
      if (!Array.isArray(h.fn.body)) continue;
      meta.lines.push({ k: 'note', text: '# from test.afterEach (agentsurf stops at a failing step, so these run only after a pass)' });
      this.tr.body(h.fn.body, fixtureEnv(h.fn, h.env), meta);
    }
    const title = [...scope.titles, name].join(' › ');
    const out: Line[] = [{ k: 'note', text: `## ${title.replace(/\s*\n\s*/g, ' ')}` }];
    if (use.base !== undefined) out.push({ k: 'note', text: `# base: ${use.base}` });
    if (use.profile !== undefined) out.push({ k: 'note', text: `# profile: ${use.profile}` });
    for (const t of use.todos) out.push({ k: 'todo', text: t });
    if (meta.skip) out.push({ k: 'note', text: '# skip: on' });
    if (meta.timeoutS) out.push({ k: 'note', text: `# timeout: ${meta.timeoutS}` });
    for (const d of scope.each) {
      if (d.values.some((v) => v.includes(','))) for (const v of d.values) out.push({ k: 'note', text: `# each: ${d.name} in ${v}` });
      else out.push({ k: 'note', text: `# each: ${d.name} in ${d.values.join(', ')}` });
    }
    // the test's custom fixtures that a module function makes: # setup: import that module#function, as the fixture did
    const used = new Set<string>();
    for (const f of [fn, ...scope.before.map((h) => h.fn), ...scope.after.map((h) => h.fn)]) {
      const p = f.params[0];
      if (p?.t === 'pobj') for (const q of p.props) used.add(q.key);
    }
    for (const k of used) {
      const def = this.ctx.fixtureDefs.get(k);
      if (!def) continue;
      if (def.worker) this.fileSetup.add(def.cmd);
      else if (!out.some((l) => l.text === `# setup: ${def.cmd}`)) out.push({ k: 'note', text: `# setup: ${def.cmd}` });
    }
    const body = meta.lines.length ? meta.lines : [{ k: 'todo' as const, text: '# TODO: this test has no steps agentsurf could convert' }];
    this.blocks.push({ head: out, body });
  }
}

/** Translate a Playwright Test spec into an agentsurf test file. */
export function convertPlaywright(source: string, opts: { file?: string; cwd?: string; navigationWrappers?: string[] } = {}): ConvertResult {
  const file = resolve(opts.cwd ?? process.cwd(), opts.file ?? 'spec.ts');
  const ctx: Ctx = { navigationWrappers: new Set(opts.navigationWrappers), src: source, file, cwd: opts.cwd ?? process.cwd(), fixtures: new Map(), fixtureDefs: new Map(), modules: new Map() };
  const env: Env = new Map();
  const conv = new Converter(ctx, { file, src: source, env });
  let stmts: Stmt[];
  try {
    stmts = new Parser(tokenize(source).toks, source).program();
  } catch (e) {
    if (!(e instanceof ParseError)) throw e;
    throw new Error(`could not read ${opts.file ?? 'the spec'}: ${e.message}`);
  }
  env.set('test', { k: 'test' });
  env.set('expect', { k: 'expect' });
  env.set('__dirname', { k: 'dir', path: dirname(file) });
  const scope: Scope = { titles: [], before: [], after: [], use: { steps: [], todos: [] }, each: [], env };
  conv.walk(stmts, scope);

  const lines: Line[] = [{ k: 'note', text: `# Converted from ${opts.file ?? 'a Playwright spec'} by agentsurf test --from-playwright.` }];
  if (conv.fileUse.base !== undefined) lines.push({ k: 'note', text: `# base: ${conv.fileUse.base}` });
  if (conv.fileUse.profile !== undefined) lines.push({ k: 'note', text: `# profile: ${conv.fileUse.profile}` });
  for (const t of conv.fileUse.todos) lines.push({ k: 'todo', text: t });
  for (const cmd of conv.fileSetup) lines.push({ k: 'note', text: `# setup: ${cmd}` });
  for (const [name, props] of ctx.fixtures) {
    if (ctx.fixtureDefs.has(name)) continue;
    const list = [...props].sort();
    lines.push({ k: 'todo', text: `# TODO: fixture '${name}' is not converted: a # setup: command that prints ${list.map((p) => `${p}=…`).join(', ')} lines gives the tests ${list.map((p) => '${' + p + '}').join(', ')}` });
  }
  lines.push(...conv.head);
  // the file's test.use steps (emulate, headers) start every test
  const fileSteps = conv.fileUse.steps.map((text): Line => ({ k: 'step', text }));
  for (const b of conv.blocks) lines.push({ k: 'note', text: '' }, ...b.head, ...fileSteps, ...b.body);
  const text = lines.map((l) => l.text).join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
  return {
    text,
    tests: conv.blocks.length,
    steps: lines.filter((l) => l.k === 'step').length,
    todos: lines.filter((l) => l.k === 'todo').length,
  };
}
