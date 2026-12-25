// Which option of a list the words of a step mean: one rule for every engine. A person who is told "Subtract" takes
// "(–) Subtract", and asks back when two options would do. So do we: the first step that fits exactly one option decides,
// and one that fits several stops the search.

export interface Pick {
  /** the option meant */
  at?: number;
  /** it is not written as asked: say what was taken */
  loose?: boolean;
  /** several would do */
  many?: number[];
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const low = (s: string) => squash(s).toLowerCase();
/** Words and numbers only. A sign that belongs to a number is part of it: -5 is not 5, and < $50 is not > $50. */
const bare = (s: string): string =>
  squash(
    low(s)
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .replace(/[\u2012-\u2015\u2212]/g, '-')
      .replace(/(\p{L})['’](?=\p{L})/gu, '$1')
      .replace(/([-+<>≤≥=~±])(?=\s*[$€£¥₹]?\s*\d)|(\d)(\+)/g, (_, sign, digit) => (sign ? ` ${SIGNS[sign] ?? ''}` : `${digit}plus`))
      .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
      .replace(/(\d)[.,](?=\d)/g, '$1point')
      .replace(/[^\p{L}\p{N}]+/gu, ' '),
  );
const SIGNS: Record<string, string> = { '-': 'minus', '+': 'plus', '<': 'under', '>': 'over', '≤': 'upto', '≥': 'from', '=': 'equals', '~': 'about', '±': 'plusminus' };
const NOT = /\b(?:not?|non|none|without|except|never|dont|cannot|isnt)\b/;

/** `values`: what the options send; one with an empty value is a prompt ("Choose a state") and is only taken by its very name. */
export function pickOption(names: string[], wanted: string, values: (string | undefined)[] = []): Pick {
  const w = low(wanted);
  const l = names.map(low);
  let at = names.findIndex((n) => squash(n) === squash(wanted));
  if (at < 0) at = l.indexOf(w);
  if (at >= 0) return { at };
  if (w) at = values.findIndex((v) => v !== undefined && low(v) === w);
  if (at >= 0) return { at };
  const b = bare(wanted);
  if (!b) return {};
  const real = names.map((n, i) => (values[i] === '' ? '' : bare(n)));
  const has = NOT.test(b);
  const steps: ((n: string) => boolean)[] = [
    (n) => n === b,
    (n) => n.startsWith(b + ' '),
    (n) => ` ${n} `.includes(` ${b} `),
    // "Jul" for July; a number is never the start of another
    (n) => b.length > 2 && !/\d$/.test(b) && n.startsWith(b),
  ];
  for (const fits of steps) {
    // "available" does not choose "Not available"
    const hits = real.flatMap((n, i) => (n && fits(n) && NOT.test(n) === has ? [i] : []));
    // the same words twice (a list in two groups) are one choice only when they send the same
    if (hits.length && hits.every((i) => l[i] === l[hits[0]] && values[i] === values[hits[0]])) return { at: hits[0], loose: true };
    if (hits.length) return { many: hits };
  }
  return {};
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** The refusal for a pick that is none: the options that would do, else those there are. */
export function noOption(p: Pick, names: string[], wanted: string): { msg: string; hint: string } {
  const list = (p.many ? p.many.map((i) => names[i]) : names).map((n) => clip(squash(n), 80));
  const shown = list.slice(0, p.many ? 20 : 30).join(' | ') + (list.length > (p.many ? 20 : 30) ? ' | …' : '');
  return p.many ? { msg: `"${clip(wanted, 60)}" fits ${p.many.length} options`, hint: `write the one you mean: ${shown}` } : { msg: `no option "${clip(wanted, 60)}"`, hint: `options: ${shown}` };
}

/** What the reply says of an option that is not written as asked. */
export const chose = (name: string, wanted: string): string => `chose option "${clip(squash(name), 80)}" for "${clip(wanted, 60)}"`;
