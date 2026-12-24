// What an agent's tool returned, read from its transcript, for the judge.

import { readFileSync } from 'node:fs';
import { blind, type Picture } from './judge.ts';

/**
 * What the agent saw, for the judge: every tool result of the transcript, oldest first, within `maxChars`. The newest
 * result keeps up to 15k characters and earlier ones up to 8k each, newest first while they fit. A picture is only
 * marked: the judge cannot see it. (Before 2026-12-22 the judge got the last three results within 12k characters, and
 * failed right answers whose evidence was on an earlier page; `--rejudge` rebuilds this from the transcripts.)
 */
export function evidence(path: string, limits = { all: 70_000, last: 15_000, earlier: 8_000 }): string {
  const texts = toolResults(path).map((parts) => parts.map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : p.type === 'image' ? '[a screenshot the agent saw; not available to you]' : '')).filter(Boolean).join('\n')).filter((t) => t.trim());
  const out: string[] = [];
  let left = limits.all;
  for (let k = texts.length - 1; k >= 0 && left > 200; k--) {
    const cap = Math.min(left, k === texts.length - 1 ? limits.last : limits.earlier);
    const t = texts[k]!;
    out.unshift(t.length > cap ? t.slice(0, cap) + `\n… [${t.length - cap} more characters]` : t);
    left -= Math.min(t.length, cap);
  }
  return out.join('\n--- next tool result ---\n');
}

type ResultPart = { type: string; text?: string; source?: { type?: string; media_type?: string; data?: string } };

/** The content of every tool result in a transcript, oldest first. */
export function toolResults(path: string): ResultPart[][] {
  const out: ResultPart[][] = [];
  try {
    for (const l of readFileSync(path, 'utf8').split('\n')) {
      if (!l.includes('"tool_result"')) continue;
      const d = JSON.parse(l);
      if (d.type !== 'user' || !Array.isArray(d.message?.content)) continue;
      for (const b of d.message.content) {
        if (b.type !== 'tool_result') continue;
        out.push(typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : Array.isArray(b.content) ? b.content : []);
      }
    }
  } catch {}
  return out;
}

/** v3: whole pages fit, so a tool that prints much is not judged on the first tenth of it; and nothing in it names the tool. */
export const evidenceV3 = (path: string) => blind(evidence(path, { all: 240_000, last: 80_000, earlier: 40_000 })).replaceAll('[a screenshot the agent saw; not available to you]', '[a picture]');

/** The last pictures a tool returned, for the v3 judge. */
export function pictures(path: string, n = 3): Picture[] {
  return toolResults(path).flat().filter((p) => p.type === 'image' && p.source?.type === 'base64' && p.source.data).slice(-n).map((p) => ({ media_type: p.source!.media_type!, data: p.source!.data! }));
}
