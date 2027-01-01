import { SecretStore } from './guard/secrets.ts';
import type { SurfLocator, SurfState, SurfSteps, SurfTarget } from './steps.mjs';

type Arg = string | number | boolean;
type Options = Record<string, Arg | undefined>;

// The DSL decodes only these escapes. JSON.stringify would corrupt CR, NUL,
// backspace, form feed, and lone surrogates by writing escapes it doesn't read.
function literal(value: Arg): string {
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return String(value);
  if (typeof value !== 'string') throw new TypeError('Expected an AgentSurf string, number or boolean');
  if (SecretStore.hasHandles(value)) throw new TypeError('Typed steps do not accept secret handles');
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\t', '\\t') + '"';
}

function integer(value: number, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError(`Expected an integer of at least ${minimum}`);
  return value;
}

function timeout(ms?: number): number | undefined {
  // AgentSurf interprets quantities under 100 as seconds.
  if (ms === undefined) return undefined;
  integer(ms, 0);
  return ms < 100 ? ms / 1000 : ms;
}

function pageText(text: string): string {
  if (!text.trim()) throw new TypeError('Expected nonblank page text');
  // The parser recognizes a leading css= as a selector. Text checks trim
  // whitespace after parsing, so a space keeps that prefix literal.
  return /^css\s*=/i.test(text) ? ' ' + text : text;
}

function locate(query: SurfLocator): Options {
  const { role, name, label, testId, css, exact, in: scope } = query;
  const keys = [role, label, testId, css].filter(v => v !== undefined);
  if (keys.length !== 1 || typeof keys[0] !== 'string' || !keys[0].trim() || (name !== undefined && !role)) {
    throw new TypeError('Choose one locator by role, label, testId or css');
  }
  // A bare heading uses the plain text checker, which doesn't count elements.
  return { role, name, label, testid: testId, css, exact: role?.toLowerCase() === 'heading' && !name ? exact ?? false : exact, in: scope };
}

function stateOptions(state: SurfState): Options {
  const { checked, disabled, focused, selected, expanded, pressed, value, text, attr } = state;
  return { checked, disabled, focused, selected, expanded, pressed, value, text, attr };
}

function batch(lines: string[]): SurfSteps {
  function append(line: string): SurfSteps {
    if (lines.length >= 40) throw new RangeError('AgentSurf accepts at most 40 steps per call');
    return batch([...lines, line]);
  }

  function script(verb: 'js' | 'peek' | 'init', code: string): SurfSteps {
    if (typeof code !== 'string' || !code.trim()) throw new TypeError('Expected nonblank JavaScript source');
    if (SecretStore.hasHandles(code)) throw new TypeError('Typed steps do not accept secret handles');
    return append(verb + '(json=' + JSON.stringify(code) + ')');
  }

  function add(verb: string, args: Arg[] = [], options: Options = {}): SurfSteps {
    const fields = args.map(literal);
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) fields.push(key + '=' + literal(value));
    }
    return append(verb + '(' + fields.join(', ') + ')');
  }

  function act(verb: string, target: SurfTarget, ...values: string[]): SurfSteps {
    if (typeof target === 'string') return add(verb, [target, ...values]);
    if (typeof target === 'number') return add(verb, [integer(target, 1), ...values]);
    const opts = locate(target);
    if (opts.role && !opts.name) throw new TypeError('An action by role needs a name');
    return add(verb, values, opts);
  }

  function source(): string {
    if (!lines.length) throw new Error('Empty AgentSurf program');
    return lines.join('; ');
  }

  return Object.freeze<SurfSteps>({
    js: code => script('js', code),
    peek: code => script('peek', code),
    init: code => script('init', code),
    open: url => add('open', [url]),
    back: () => add('back'),
    forward: () => add('forward'),
    reload: () => add('reload'),
    view: () => add('view'),
    read: () => add('read'),
    find: (text, options) => add('find', [text], { from: options?.from === undefined ? undefined : integer(options.from, 1) }),
    links: filter => add('links', filter === undefined ? [] : [filter]),
    click: target => act('click', target),
    hover: target => act('hover', target),
    fill: (target, value) => act('fill', target, value),
    select: (target, option) => act('select', target, option),
    check: target => act('check', target),
    uncheck: target => act('uncheck', target),
    press: key => add('press', [key]),
    submit: () => add('submit'),
    expectText: (text, options) => add('expect', [pageText(text)], { in: options?.in, timeout: timeout(options?.timeoutMs) }),
    expectNoText: (text, options) => add('expect', [], { not: pageText(text), in: options?.in, timeout: timeout(options?.timeoutMs) }),
    expectUrl: (url, options) => add('expect', [], { url, timeout: timeout(options?.timeoutMs) }),
    expectTitle: (title, options) => add('expect', [], { title, timeout: timeout(options?.timeoutMs) }),
    expect: (locator, state = {}) => add('expect', [], { ...locate(locator), ...stateOptions(state), timeout: timeout(state.timeoutMs) }),
    expectHidden: (locator, options) => add('expect', [], { ...locate(locator), hidden: true, timeout: timeout(options?.timeoutMs) }),
    expectCount: (locator, n, options) => add('expect', [], { ...locate(locator), n: integer(n, 0), timeout: timeout(options?.timeoutMs) }),
    run: async session => session.surf(source()),
    toString: source,
  });
}

export function steps(): SurfSteps {
  return batch([]);
}
