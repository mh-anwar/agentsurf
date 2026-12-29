// Recognize a complete, small classic script. The result describes text replacements only.
// There is no interpreter, ambient scope, DOM access or I/O here. The caller must check
// document eligibility, the targets and request policy before using a plan.
export interface TextPlan {
  url?: string;
  format?: 'json' | 'text';
  ids: string[];
  render(input: unknown): string[] | undefined;
}

type Scalar = string | number | boolean | null;
type Term = Scalar | string[]; // a path from the second callback's argument
const OUTPUT_LIMIT = 64 * 1024;
const RESERVED = new Set(('document arguments eval await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield').split(' '));

function read(input: unknown, path: string[]): Scalar | undefined {
  for (const key of path) {
    if (!input || typeof input !== 'object') return;
    const proto = Object.getPrototypeOf(input);
    if (proto !== Object.prototype && proto !== null && !Array.isArray(input)) return;
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field || !field.enumerable || !('value' in field)) return;
    input = field.value;
  }
  if (typeof input === 'string' || typeof input === 'boolean' || input === null || (typeof input === 'number' && Number.isFinite(input))) return input;
}

function render(expressions: Term[][], input: unknown): string[] | undefined {
  const output: string[] = [];
  let remaining = OUTPUT_LIMIT;
  for (const terms of expressions) {
    let value: Scalar | undefined;
    for (const term of terms) {
      const v = Array.isArray(term) ? read(input, term) : term;
      if (v === undefined || (typeof v === 'string' && v.length > remaining)) return;
      // JavaScript + is left-associative, including any sums before the first string.
      if (value === undefined) value = v;
      else if (typeof value === 'string' || typeof v === 'string') value = String(value) + String(v);
      else value = Number(value) + Number(v);
      if (typeof value === 'string' && value.length > remaining) return;
    }
    const text = String(value ?? ''); // null clears textContent
    remaining -= text.length;
    if (remaining < 0) return;
    output.push(text);
  }
  return output;
}

const unsupported = Symbol('unsupported script');
function requireToken(ok: boolean): asserts ok {
  if (!ok) throw unsupported;
}

function parse(js: string): TextPlan {
  // Sticky matching means no skipped comments, punctuation, escapes or code. Only
  // arrows and the async introducer forbid a line terminator.
  const token = /\s*([A-Za-z_$][\w$]*|0|[1-9]\d*|'(?:[^'\\\r\n]|\\['"\\nrt/])*'|"(?:[^"\\\r\n]|\\['"\\nrt/])*"|=>|[.()[\]{}=+;])/y;
  const tokens: string[] = [];
  while (token.lastIndex < js.length) {
    const match = token.exec(js);
    requireToken(!!match);
    if (match[1] === '=>' || tokens.at(-1) === 'async') requireToken(!/[\n\r\u2028\u2029]/.test(match[0]));
    tokens.push(match[1]);
  }
  let i = 0;
  function eat(s: string) {
    if (tokens[i] !== s) return false;
    i++;
    return true;
  }
  const need = (s: string) => requireToken(eat(s));
  function identifier() {
    const s = tokens[i++];
    requireToken(!!s && /^[A-Za-z_$]/.test(s));
    return s;
  }
  function literal() {
    const s = tokens[i++];
    requireToken(!!s && /^['"]/.test(s));
    return s.slice(1, -1).replace(/\\(.)/g, (_, c) => c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c);
  }
  function binding() {
    const name = identifier();
    requireToken(!RESERVED.has(name) && name !== 'fetch');
    return name;
  }
  function callback() {
    need('.'); need('then'); need('(');
    const parens = eat('(');
    const name = binding();
    if (parens) need(')');
    need('=>');
    return name;
  }

  let url: string | undefined;
  let format: TextPlan['format'];
  let data: string | undefined;
  function request() {
    need('fetch'); need('('); url = literal(); need(')');
    requireToken(url.length > 0 && !/[\x00-\x20\x7f]/.test(url));
  }
  function decode() {
    need('.');
    const method = identifier();
    requireToken(method === 'json' || method === 'text');
    format = method;
    need('('); need(')');
  }
  const asyncBlock = eat('(');
  if (asyncBlock) {
    // (async () => { const r = await fetch(...); const x = await r.json(); ... })()
    need('async'); need('('); need(')'); need('=>'); need('{');
    need('const');
    const first = binding();
    need('='); need('await');
    if (eat('(')) {
      need('await'); request(); need(')'); decode();
      data = first;
    } else {
      request(); need(';'); need('const');
      data = binding();
      requireToken(first !== data);
      need('='); need('await'); need(first); decode();
    }
    need(';');
  } else if (tokens[i] === 'fetch') {
    request();
    const response = callback();
    need(response); decode(); need(')');
    data = callback();
  }

  function term(): Term {
    const next = tokens[i];
    if (next && /^['"]/.test(next)) return literal();
    if (eat('true')) return true;
    if (eat('false')) return false;
    if (eat('null')) return null;
    if (next && /^\d/.test(next)) return Number(tokens[i++]);
    requireToken(data !== undefined && eat(data));
    const path: string[] = [];
    while (tokens[i] === '.' || tokens[i] === '[') {
      requireToken(format === 'json' && path.length < 8);
      if (eat('.')) path.push(identifier());
      else {
        need('[');
        const key = tokens[i++];
        requireToken(!!key && /^\d{1,9}$/.test(key));
        path.push(key);
        need(']');
      }
    }
    return path;
  }

  const ids: string[] = [];
  const expressions: Term[][] = [];
  const block = asyncBlock || (data !== undefined && eat('{'));
  do {
    need('document'); need('.');
    const selector = eat('querySelector');
    if (!selector) need('getElementById');
    need('(');
    const target = literal();
    const id = selector ? target.slice(1) : target;
    requireToken(!selector || target.startsWith('#'));
    requireToken(/^[A-Za-z_][\w-]*$/.test(id) && ids.length < 16 && !ids.includes(id));
    ids.push(id);
    need(')'); need('.'); need('textContent'); need('=');
    const terms = [term()];
    while (eat('+')) {
      requireToken(terms.length < 16);
      terms.push(term());
    }
    expressions.push(terms);
    if (data && !block) break; // an expression-bodied arrow has just one assignment
  } while (eat(';') && i < tokens.length && tokens[i] !== '}');
  if (block) need('}');
  if (data) {
    need(')');
    if (asyncBlock) { need('('); need(')'); }
    eat(';');
  }
  requireToken(i === tokens.length);
  return { url, format, ids, render: input => render(expressions, input) };
}

export function textPlan(js: string): TextPlan | undefined {
  if (!js || js.length > 8192) return;
  try {
    return parse(js.trim());
  } catch (error) {
    if (error !== unsupported) throw error;
  }
}
