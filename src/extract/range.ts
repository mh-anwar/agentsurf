// A range of addresses: 'https://x.example/list?offset={0..4160..40}' (from..to..step, both ends included),
// '{01..12}' (padded), '{cats,dogs}' (a list). Several braces count like an odometer, the last one fastest; several
// addresses are separated by spaces. Nothing is written out until it is asked for.

import { normalizeUrl } from '../runtime.ts';
import { AwError } from '../types.ts';

export interface UrlRange {
  total: number;
  /** the i-th address, from 0 */
  at(i: number): string;
}

const BRACE = /\{(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?\}|\{([^{}]*,[^{}]*)\}/g;

export const hasRange = (s: string): boolean => s.search(BRACE) >= 0;

interface Part {
  n: number;
  at(i: number): string;
}

function partOf(m: RegExpMatchArray): Part {
  if (m[4] !== undefined) {
    const items = m[4].split(',').map((s) => s.trim());
    return { n: items.length, at: (i) => items[i] };
  }
  const a = Number(m[1]);
  const b = Number(m[2]);
  const step = Math.abs(Number(m[3] ?? 1));
  if (!step || ![a, b, step].every(Number.isSafeInteger)) throw new AwError('bad_request', `${m[0]} is not a range`, "write from..to or from..to..step: 'https://site/list?offset={0..400..40}'");
  const pad = [m[1], m[2]].some((s) => /^-?0\d/.test(s)) ? Math.max(m[1].length, m[2].length) : 0;
  return { n: Math.floor(Math.abs(b - a) / step) + 1, at: (i) => String(a + (b >= a ? i : -i) * step).padStart(pad, '0') };
}

export function expandUrls(spec: string, base?: string): UrlRange {
  // spaces inside braces belong to the list
  const list = spec.trim().match(/(?:\{[^{}]*\}|[^\s{}]|[{}])+/g) ?? [];
  if (!list.length) throw new AwError('bad_request', 'an address is needed');
  const each = list.map((text) => {
    const marks = [...text.matchAll(BRACE)];
    const parts = marks.map(partOf);
    const total = parts.reduce((a, p) => a * p.n, 1);
    if (total > 1_000_000) throw new AwError('bad_request', `${text.slice(0, 100)} is ${total} addresses`, 'narrow the range');
    return {
      total,
      at(i: number): string {
        let out = '';
        let end = text.length;
        for (let k = marks.length - 1; k >= 0; k--) {
          const m = marks[k];
          out = parts[k].at(i % parts[k].n) + text.slice(m.index! + m[0].length, end) + out;
          end = m.index!;
          i = Math.floor(i / parts[k].n);
        }
        const url = normalizeUrl(text.slice(0, end) + out, base);
        try {
          return new URL(url).href;
        } catch {
          throw new AwError('bad_request', `not an address: ${url.slice(0, 200)}`);
        }
      },
    };
  });
  return {
    total: each.reduce((a, e) => a + e.total, 0),
    at(i) {
      for (const e of each) {
        if (i < e.total) return e.at(i);
        i -= e.total;
      }
      throw new RangeError('past the end of the range');
    },
  };
}
