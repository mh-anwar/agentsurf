// shot(): a picture of the page, for the agent to look at and, with a name or save=1, a file.
//
//   shot()  shot(12)  shot(full=1)           the visible page, one element, the whole page
//   shot('home.png')  shot(12, 'btn.webp')   also saved, full size: .png .jpg .webp .pdf, under the folders download() may use
//   shot('home.png', widths='390,1280')      one per viewport width: home-390.png, home-1280.png
//   shot(annotate=1)                         with the view's element numbers drawn on it
//   shot(pdf=1)                              a PDF of the page
//
// Over the shell (RunOptions.files) every picture is saved, since nobody sees one that is only returned.

import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { Step } from '../dsl.ts';
import { pictureInfo, safeName, settle, targetDir } from '../pictures/files.ts';
import { needCap, type RunCtx } from '../runtime.ts';
import { allActs } from '../session.ts';
import { AwError, type Loaded } from '../types.ts';
import { atWidths, inChrome, widthsOf } from './index.ts';
import { shotLine } from './shots.ts';

type Env = Record<string, string | undefined>;
type FileType = 'png' | 'jpeg' | 'webp' | 'pdf';

const truthy = (v: unknown) => v !== undefined && v !== false && v !== 0 && !/^(0|no|false|off)$/i.test(String(v));
const NAMED = /\.(png|jpe?g|webp|pdf)$/i;
const TYPES: Record<string, FileType> = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', webp: 'webp', pdf: 'pdf' };

/** Where a picture goes: its folder (none: the session's downloads folder), its name without extension, and its type. */
export interface ShotFile {
  dir?: string;
  stem: string;
  type: FileType;
  /** as the agent wrote it */
  ext: string;
  /** the agent chose the name */
  named: boolean;
}

/** Element numbers for shot(annotate=1): the numbers the text view shows, by live node. */
function labelsFor(rc: RunCtx): { n: number; num: number }[] {
  const out: { n: number; num: number }[] = [];
  for (const { act } of allActs(rc.page)) if (act.n !== undefined && out.length < 400) out.push({ n: act.n, num: rc.refs.of(act) });
  return out;
}

const sizeOf = (b: Buffer): { w: number; h: number } | undefined => {
  const { w, h } = pictureInfo(b);
  return w && h ? { w, h } : undefined;
};

const stamp = () => new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);

/** The name a step gives its file, and what is left of its arguments (a target). */
export function fileOf(step: Step): { path?: string; target?: string | number } {
  const o = step.opts;
  const args = step.args.filter((a): a is string | number => typeof a === 'string' || typeof a === 'number');
  const at = args.findIndex((a) => typeof a === 'string' && NAMED.test(a.trim()));
  let path = at >= 0 ? String(args.splice(at, 1)[0]) : undefined;
  for (const k of ['path', 'file', 'to', 'save']) {
    const v = o[k];
    if (path !== undefined || typeof v !== 'string' || !v.trim() || (k === 'save' && (!truthy(v) || /^(1|true|yes|on)$/i.test(v)))) continue;
    if (/\.\w{1,5}$/.test(v) && !NAMED.test(v)) throw new AwError('bad_request', `a screenshot cannot be saved as ${v.slice(0, 80)}`, "use .png, .jpg, .webp or .pdf: shot('page.png')");
    // to='shots' is a folder, as for download(); any other name without an extension is a PNG
    path = NAMED.test(v) ? v : k === 'to' ? v.replace(/\/*$/, '/') : v + '.png';
  }
  return { path: path?.trim(), target: args[0] };
}

export function shotFile(path: string | undefined, pdf: boolean): ShotFile {
  if (path === undefined || path.endsWith('/')) return { dir: path, stem: `shot-${stamp()}`, type: pdf ? 'pdf' : 'jpeg', ext: pdf ? 'pdf' : 'jpg', named: false };
  const p = path.replace(/^~(?=\/)/, homedir());
  const ext = NAMED.exec(p)![1];
  return { dir: dirname(p), stem: basename(p).slice(0, -ext.length - 1), type: TYPES[ext.toLowerCase()], ext, named: true };
}

/** The folder, refused before a browser is started for the picture; a picture nobody named has a place even with downloads off. */
function folder(env: Env, rc: RunCtx, f: ShotFile): string {
  try {
    return targetDir(env, rc.rec.id, f.dir);
  } catch (e) {
    if (f.dir === undefined && e instanceof AwError && /turned off/.test(e.message)) return mkdtempSync(join(tmpdir(), 'agentsurf-files-'));
    throw e;
  }
}

/** Write it under its name; never over another file (settle). */
async function keep(rc: RunCtx, dir: string, stem: string, f: ShotFile, data: Buffer): Promise<string> {
  const name = safeName(`${stem}.${f.ext}`, f.type === 'pdf' ? 'application/pdf' : `image/${f.type}`);
  const tmp = join(dir, `.${name}.${process.pid}-${Math.random().toString(36).slice(2, 8)}.part`);
  try {
    writeFileSync(tmp, data, { flag: 'wx' });
  } catch (e) {
    throw new AwError('bad_request', `cannot write in ${dir}: ${(e as NodeJS.ErrnoException).code ?? 'error'}`);
  }
  const { path } = await settle(tmp, dir, name, data.length, createHash('sha256').update(data).digest('hex'));
  if (basename(path) !== name) rc.note(`${name} was already there with another picture; it is kept, and this one is ${basename(path)}`);
  return path;
}

/** A line of its own that leaves the page's text to be shown as after any other step. */
function say(rc: RunCtx, line: string): void {
  const stale = rc.stale;
  rc.emit(line);
  rc.stale = stale;
}

export interface Taken {
  w: number;
  path?: string;
  size?: { w: number; h: number };
  bytes: number;
  image?: Loaded['image'];
}

/** One picture per viewport width, saved when `file` is given; `returns`: also for the agent to look at (rc.images). */
export async function shotsAt(rc: RunCtx, widths: number[], o: { env: Env; file?: ShotFile; full?: boolean; annotate?: boolean; returns?: boolean; each?: (w: number, t: Taken) => Promise<void> }): Promise<Taken[]> {
  const dir = o.file && folder(o.env, rc, o.file);
  return atWidths(rc, widths, async (w) => {
    const f = o.file;
    const res = await rc.live({ do: 'shot', full: o.full, w, quiet: !o.returns, file: f ? { type: f.type as 'png', quality: 60 } : undefined, labels: o.annotate ? labelsFor(rc) : undefined });
    const kept = Buffer.from((f ? res.file : res.image)?.data ?? '', 'base64');
    if (!kept.length) throw new AwError('internal', `the browser returned no screenshot at ${w} px`);
    const path = f && (await keep(rc, dir!, f.named ? `${f.stem}-${w}` : f.stem.replace(/^shot-/, `shot-w${w}-`), f, kept));
    const t: Taken = { w, path, size: sizeOf(kept), bytes: kept.length, image: res.image };
    await o.each?.(w, t);
    return t;
  });
}

export async function shotVerb(rc: RunCtx, step: Step, env: Env): Promise<void> {
  const o = step.opts;
  const { path, target: named } = fileOf(step);
  const pdf = truthy(o.pdf) || /\.pdf$/i.test(path ?? '');
  const annotate = truthy(o.annotate);
  const full = truthy(o.full) || truthy(o.fullpage);
  const save = path !== undefined || truthy(o.save) || !!rc.files;
  const file = save || pdf ? shotFile(path, pdf) : undefined;
  if (pdf && file) file.type = file.ext = 'pdf';
  if (file?.type === 'webp' && rc.rec.page && (rc.rec.engine === 'firefox' || rc.rec.engine === 'webkit')) throw new AwError('unsupported', `${rc.rec.engine} saves screenshots as .png or .jpg`);
  // a folder that is refused is refused before anything else happens
  const dir = file && o.widths === undefined ? folder(env, rc, file) : undefined;
  const returns = rc.files !== 'only';

  if (o.widths !== undefined && !pdf) {
    await inChrome(rc, 'screenshots');
    await rc.ensureLive();
    const widths = (await widthsOf(rc, step))!;
    const taken = await shotsAt(rc, widths, { env, file, full, annotate, returns: returns && !truthy(o.save) });
    rc.emit(taken.map((t) => (file?.named ? saved(t.path!, t.size) : shotLine(t.w, t.path ?? 'screenshot attached', t.size, t.bytes))).join('\n'));
    return;
  }
  if (annotate) await inChrome(rc, 'screenshots');
  else await needCap(rc, pdf ? 'pdf' : 'pixels', 'screenshots', !pdf);
  if (annotate) await rc.ensureLive();
  let n: number | undefined;
  if (named !== undefined) {
    const r = rc.resolve({ ...step, args: [named] });
    if ('portable' in r) throw new AwError('bad_request', `${r.n} is from an earlier page`);
    n = r.act.n;
  }
  const res = await rc.live({ do: 'shot', full, n, pdf, quiet: !returns, file: file && !pdf ? { type: file.type as 'png', quality: 80 } : undefined, labels: annotate ? labelsFor(rc) : undefined });
  if (file) {
    const data = Buffer.from(res.file?.data ?? '', 'base64');
    if (!data.length) throw new AwError('internal', 'the browser returned no screenshot');
    say(rc, saved(await keep(rc, dir!, file.stem, file, data), sizeOf(data)));
  }
  if (!pdf && returns) rc.note('screenshot attached' + (annotate ? ' (element numbers drawn on it)' : ''));
}

export function saved(path: string, size?: { w: number; h: number }): string {
  return `saved ${path}${size ? ` (${size.w}x${size.h})` : ''}`;
}

/** The path in a "saved …" line of a program's answer (the test runner's reports). */
export function savedPath(text: string): string | undefined {
  return /^saved (.+) \(\d+x\d+\)$/m.exec(text)?.[1];
}
