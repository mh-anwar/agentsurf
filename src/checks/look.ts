// look('localhost:3000', widths='390,1280'): one step to check a page. Per width a picture and what is wrong with the
// layout there, then what the page logged and which requests failed. Nothing here measures anything itself: the pictures
// are shot()'s, the layout lines overflow()'s and the controls check of inpage.ts, the rest expect(console=0, requests=0)'s.

import type { Step } from '../dsl.ts';
import { pictureInfo } from '../pictures/files.ts';
import { needChrome, type RunCtx } from '../runtime.ts';
import { AwError } from '../types.ts';
import { actsByNode, probe, problemLines, widthsOf } from './index.ts';
import type { ControlsReport, OverflowReport } from './inpage.ts';
import { controlLines, overflowLines } from './report.ts';
import { fileOf, shotFile, shotsAt } from './shot.ts';

const truthy = (v: unknown) => v !== undefined && v !== false && v !== 0 && !/^(0|no|false|off)$/i.test(String(v));

/** a phone and a laptop */
const WIDTHS = '390,1280';
/** layout lines per width; the steps that list everything are named when there are more */
const LINES = 4;
/** pictures returned with the answer, in tokens as Claude counts them (width x height / 750); the rest stay files */
const PICTURE_TOKENS = 1600;

/** The most lines that fit, and how many were left out. */
function few(lines: string[], n: number, more: string): string[] {
  return lines.length <= n ? lines : [...lines.slice(0, n - 1), `… ${lines.length - n + 1} more: ${more}`];
}

async function layout(rc: RunCtx, w: number): Promise<string[]> {
  const acts = actsByNode(rc);
  const r: OverflowReport = await probe(rc, 'overflow', { clipped: true, max: 20 });
  const wide = overflowLines({ ...r, clipped: undefined, hits: r.hits.slice(0, 5) }, acts, rc.refs);
  const c: ControlsReport = await probe(rc, 'controls');
  // text cut off by its own box matters here on something to press; overflow(clipped=1) lists the rest
  const cut = (r.clipped?.hits ?? []).filter((h) => h.n !== undefined && acts.has(h.n));
  const all = [...(wide.none ? [] : few(wide.lines, LINES - 1, `overflow(widths='${w}')`)), ...controlLines(c, cut, acts, rc.refs)];
  return few(all, LINES + 1, `overflow(widths='${w}', clipped=1)`);
}

/** Keep the pictures whose cost is worth it, in the order they were taken. */
function trimPictures(rc: RunCtx, from: number, widths: number[]): void {
  let left = PICTURE_TOKENS;
  const kept: number[] = [];
  const taken = rc.images.splice(from);
  taken.forEach((im, i) => {
    const { w = 0, h = 0 } = pictureInfo(Buffer.from(im.data, 'base64'));
    const cost = Math.ceil((w * h) / 750);
    if (cost > left) return;
    left -= cost;
    kept.push(widths[i]);
    rc.images.push(im);
  });
  if (kept.length < taken.length) rc.note(kept.length ? `the picture${kept.length === 1 ? '' : 's'} at ${kept.join(' and ')} px ${kept.length === 1 ? 'is' : 'are'} attached; the others are only in their files` : 'the pictures are only in their files: too large to attach');
}

export async function look(rc: RunCtx, step: Step, env: Record<string, string | undefined>): Promise<void> {
  const url = step.args.find((a): a is string => typeof a === 'string');
  if (url && /\s/.test(url.trim())) throw new AwError('bad_request', 'look takes an address: look(\'localhost:3000\', widths=\'390,1280\')', "find('words') searches the page, shot() takes one picture");
  const widths = (await widthsOf(rc, { ...step, opts: { ...step.opts, widths: step.opts.widths ?? WIDTHS } }))!;
  const { path } = fileOf({ ...step, args: [] });
  const file = shotFile(path, false);
  if (file.type === 'pdf') throw new AwError('bad_request', 'look saves pictures: .png, .jpg or .webp');
  if (url) {
    if (!(await rc.rt.available('chrome'))) throw new AwError('unsupported', 'look() needs the chrome engine, which is not available', 'install Chrome or set AGENTSURF_CHROME');
    // straight in the browser, and fresh: its log and its requests are those of this load
    const pin = rc.rec.engine;
    rc.rec.engine = 'chrome';
    try {
      await rc.verb('open', [url], { fresh: 1 });
    } finally {
      rc.rec.engine = pin;
    }
  }
  await needChrome(rc, 'look()');
  const lines: string[] = [];
  const p = rc.page;
  lines.push(`${p.title || 'no title'} — ${p.url}${p.status >= 400 ? ` (HTTP ${p.status})` : ''}`);

  const from = rc.images.length;
  const full = truthy(step.opts.full) || truthy(step.opts.fullpage);
  await shotsAt(rc, widths, {
    env,
    file,
    full,
    returns: rc.files !== 'only',
    each: async (w, t) => {
      lines.push(`${w} px: ${t.path}${t.size ? ` (${t.size.w}x${t.size.h})` : ''}`);
      const found = await layout(rc, w);
      lines.push(...(found.length ? found : ['nothing overflows, no control is covered or cut off']).map((l) => '  ' + l));
    },
  });
  trimPictures(rc, from, widths);

  const { doc, url: at, problems } = await probe(rc, 'problems');
  const allow = String(step.opts.allow ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // (Chrome logs a line for each failed request too: those are under requests)
  const log = problemLines(problems, { kind: 'console', allow: [...allow, 'Failed to load resource'], doc, url: at });
  const req = problemLines(problems, { kind: 'request', allow, doc, url: at });
  lines.push(log.total ? `console: ${log.total} error${log.total === 1 ? '' : 's'}` : 'console: no errors', ...log.lines.map((l) => '  ' + l));
  lines.push(req.total ? `requests: ${req.total} failed` : 'requests: none failed', ...req.lines.map((l) => '  ' + l));
  rc.emit(lines.join('\n'));
}
