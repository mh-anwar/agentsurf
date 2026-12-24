// Verb pack: pictures and files.
//
//   images('words'?, all=1)              the page's pictures, one line each: a number, caption, size, the largest file, its link
//   download(12) · download('url')       save files as this session (cookies, user agent, referer), every hop past the guard
//   download(images=1, to='dir')         all pictures images() lists; download('words') those that match
//   shot(12)                             a numbered picture itself (the page view of it is blank: images are not loaded)

import { mkdtempSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Arg, Step } from '../dsl.ts';
import { expandUrls } from '../extract/range.ts';
import { terms } from '../render.ts';
import { normalizeUrl, type RunCtx, type RuntimeImpl } from '../runtime.ts';
import { allActs, resolveTarget, type RefEntry } from '../session.ts';
import { estimateTokens } from '../tokens.ts';
import { hash } from '../tree.ts';
import { AwError, type Act } from '../types.ts';
import { fetchFile, RateLimited, type SavedFile } from './fetch.ts';
import { formatBytes, targetDir } from './files.ts';
import { picturesOf } from './page.ts';
import { isImageLink, type Picked, type Picture } from './pick.ts';

type Env = Record<string, string | undefined>;

const str = (a: unknown) => (a === undefined || a === null ? '' : String(a));
const truthy = (v: unknown) => v !== undefined && v !== false && v !== 0 && !/^(0|false|no|off)$/i.test(String(v));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function register(rt: RuntimeImpl, env: Env = process.env): void {
  rt.register('images', images);
  rt.register('download', (rc, step) => download(rc, step, env));
  const shot = rt.verbHandler('shot');
  if (shot) rt.register('shot', (rc, step) => (pictureOnly(rc, step) ? shotPicture(rc, step, env) : shot(rc, step)));
}

// ───────────────────────────── images ─────────────────────────────

/** Pictures with every word in their caption or addresses. */
function matching(list: Picture[], words: string): Picture[] {
  const q = terms(words);
  if (!q.length) return list;
  return list.filter((p) => {
    const hay = `${p.cap} ${p.url} ${p.href ?? ''}`.toLowerCase();
    return q.every((w) => hay.includes(w));
  });
}

/** The page's pictures; a page whose scripts put them in is moved to an engine that runs scripts. */
async function look(rc: RunCtx): Promise<Picked> {
  let got = await picturesOf(rc);
  const p = rc.page;
  if (!got.pictures.some((x) => !x.small) && !rc.isLive() && p.kind === 'html' && p.stats.scripts && p.method === 'GET' && !rc.rec.engine && (await rc.nextTier('wire'))) {
    await rc.escalate('its pictures are put in by scripts');
    got = await picturesOf(rc);
  }
  return got;
}

/** The number a picture goes by: its link's or button's when the page view has one, so click() works; else one of its own. */
function numberOf(rc: RunCtx, p: Picture, acts: Act[], taken: Set<number>): number {
  const usable = (a: Act | undefined): number | undefined => {
    if (!a) return undefined;
    const n = rc.refs.numberOf(a.f);
    const other = n === undefined ? undefined : rc.refs.get(n)?.pic;
    // one number, one picture: also over the session, where the number may have stood for another
    if (n !== undefined && (taken.has(n) || (other && other.u !== p.url))) return undefined;
    return rc.refs.of(a);
  };
  const pressable = acts.filter((a) => a.k === 'link' || a.k === 'button' || a.k === 'click');
  let n: number | undefined;
  for (const id of p.ids ?? []) if ((n = usable(pressable.find((a) => a.n === id))) !== undefined) break;
  if (n === undefined && p.href) {
    const links = pressable.filter((a) => a.href === p.href);
    n = usable(links.find((a) => p.cap && a.l === p.cap) ?? links[0]);
  }
  n ??= rc.refs.of({ f: `pic:${hash(p.url)}${hash('#' + p.url)}`, k: 'link', l: p.cap || basename(new URL(p.url).pathname), href: p.url });
  taken.add(n);
  const e = rc.refs.get(n)!;
  let at = rc.refs.pages.lastIndexOf(rc.page.url);
  if (at < 0) at = rc.refs.pages.push(rc.page.url) - 1;
  e.pic = { u: p.url, ...(p.spare ? { s: p.spare } : {}), p: at };
  return n;
}

function sizeOf(p: Picture): string {
  if (p.w && p.h) return `${p.w}x${p.h}`;
  if (p.w) return `${p.w}w`;
  return p.shown ? `shown ${p.shown[0]}x${p.shown[1]}` : '';
}

async function images(rc: RunCtx, step: Step): Promise<void> {
  const words = str(step.args[0] ?? step.opts.find);
  const got = await look(rc);
  const all = truthy(step.opts.all);
  const pool = matching(got.pictures, words);
  const list = all ? pool : pool.filter((p) => !p.small);
  const small = pool.length - list.length;
  const left = [
    small ? `${small} small left out: icons, sprites, trackers; all=1 shows them` : '',
    got.inline ? `${got.inline} drawn into the page itself (data:)` : '',
    got.waiting ? `${got.waiting} not loaded yet: scroll('bottom') first` : '',
  ].filter(Boolean).join('; ');
  if (!list.length) {
    if (!words && rc.page.kind !== 'html') return rc.emit("this page is a file, not a web page: download() saves it");
    return rc.emit(`no pictures${words ? ` match '${words}'${got.pictures.length ? ` (${plural(got.pictures.length, 'picture')} on the page)` : ''}` : ' on this page'}${left ? ` (${left})` : ''}`);
  }
  const acts = allActs(rc.page).map((r) => r.act);
  const taken = new Set<number>();
  const origin = new URL(rc.page.url).origin;
  const lines: string[] = [];
  let room = rc.remaining - 90;
  for (const p of list) {
    const size = sizeOf(p);
    const to = p.href ? ` → ${clip(p.href.startsWith(origin + '/') ? p.href.slice(origin.length) : p.href, 160)}` : '';
    const line = (n: number | string) => `[${p.cap}]${n} ${size ? size + ' ' : ''}${p.url}${to}`;
    const est = estimateTokens(line(1000)) + 1;
    if (est > room) break;
    room -= est;
    lines.push(line(numberOf(rc, p, acts, taken)));
  }
  const more = list.length - lines.length;
  const call = words ? `download('${words.replace(/'/g, "\\'")}', images=1)` : 'download(images=1)';
  rc.emit([
    `${plural(list.length, 'picture')}${words ? ` matching '${words}'` : ''}${left ? ` (${left})` : ''}:`,
    ...lines,
    ...(more ? [`… +${more} more (raise budget, or narrow with words); ${call} saves all`] : []),
  ].join('\n'));
}

// ───────────────────────────── download ─────────────────────────────

interface Want {
  url: string;
  spare?: string;
  picture: boolean;
  referer?: string;
  /** the address came from the agent, not from a page: it passes the outflow check as open() does */
  typed?: boolean;
}

const NS = 'downloads';
/** what a folder holds, by file name: enough to know a file is already there without asking the site */
type Kept = Record<string, { u: string; b: number }>;

const PAGE_EXT = /\.(?:x?html?|php\d?|aspx?|jsp|cgi)$/i;
const isFileLink = (href: string): boolean => {
  try {
    const p = new URL(href).pathname;
    return isImageLink(href) || (/\.[a-z][a-z0-9]{1,4}$/i.test(p) && !PAGE_EXT.test(p) && !/\/(?:wiki|blob|tree)\//.test(p));
  } catch {
    return false;
  }
};

function wantOf(rc: RunCtx, e: RefEntry, n: number): Want {
  const here = rc.rec.page && /^https?:/.test(rc.rec.page.url) ? rc.rec.page.url : undefined;
  if (e.pic) return { url: e.pic.u, spare: e.pic.s, picture: true, referer: (e.pic.p === undefined ? undefined : rc.refs.pages[e.pic.p]) ?? here };
  if (e.href && /^https?:/.test(e.href)) return { url: e.href, picture: isImageLink(e.href), referer: here };
  throw new AwError('bad_request', `${n} ([${clip(e.l, 60)}]) is not a picture or a link`, 'images() numbers the pictures; a button that starts a download: click() it, the browser keeps the file');
}

async function wanted(rc: RunCtx, step: Step): Promise<Want[]> {
  const here = rc.rec.page && /^https?:/.test(rc.rec.page.url) ? rc.rec.page.url : undefined;
  const out: Want[] = [];
  const args: Arg[] = [...step.args];
  if (step.opts.url !== undefined) args.push(step.opts.url);
  const onlyPictures = truthy(step.opts.images);
  const ofPage = async (words: string) => matching((await look(rc)).pictures.filter((p) => !p.small || truthy(step.opts.all)), words).map((p): Want => ({ url: p.url, spare: p.spare, picture: true, referer: rc.page.url }));
  if (!args.length) {
    if (onlyPictures) return ofPage('');
    if (here && rc.page.kind !== 'html') return [{ url: here, picture: false }];
    throw new AwError('bad_request', "download needs a picture's or link's number, a URL, words, or images=1", "download(12) · download('https://site/file.pdf') · download('sunset', to='pics') · download(images=1)");
  }
  for (const a of args) {
    const s = str(a).trim();
    if (/^\d+$/.test(s)) {
      const e = rc.refs.get(Number(s));
      if (!e) throw new AwError('bad_request', `there is no ${s}: numbers come from images() or the page view`);
      out.push(wantOf(rc, e, Number(s)));
    } else if (/^(?:https?:)?\/\/|^\.{0,2}\/|^[\w-]+(?:\.[\w-]+)+\/\S+$/i.test(s) && !/\s/.test(s)) {
      const urls = expandUrls(s, here);
      if (urls.total > 5000) throw new AwError('bad_request', `${urls.total} addresses are too many for one download()`, 'split the range');
      for (let i = 0; i < urls.total; i++) out.push({ url: urls.at(i), picture: isImageLink(urls.at(i)), referer: here, typed: true });
    } else if (onlyPictures) out.push(...(await ofPage(s)));
    else {
      // words: links to files first ("Annual report (PDF)"), then pictures, then the one link that reads so
      const q = terms(s);
      const files = allActs(rc.page).map((r) => r.act).filter((x) => x.k === 'link' && x.href && isFileLink(x.href) && q.every((w) => `${x.l} ${x.href}`.toLowerCase().includes(w)));
      const found = files.length ? files.map((x): Want => ({ url: x.href!, picture: isImageLink(x.href!), referer: here })) : await ofPage(s);
      if (!found.length) {
        const r = resolveTarget(rc.page, rc.refs, s, { verb: 'click' });
        const act = 'portable' in r ? r.portable : r.act;
        found.push(wantOf(rc, act, rc.refs.numberOf(act.f) ?? 0));
      }
      out.push(...found);
    }
  }
  const seen = new Set<string>();
  return out.filter((w) => !seen.has(w.url) && seen.add(w.url));
}

/** delay= as wait() reads it: seconds, or milliseconds from 100 up; at most 30 s */
export function delayOf(step: Step, normal: number): number {
  const v = step.opts.delay;
  if (v === undefined) return normal;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new AwError('bad_request', 'delay= is a number of seconds between requests, e.g. delay=1.5');
  return Math.min(30_000, n < 100 ? n * 1000 : n);
}

/** A whole-number option within bounds. */
export function countOf(step: Step, names: string[], normal: number, hi: number): number {
  const name = names.find((k) => step.opts[k] !== undefined);
  if (!name) return normal;
  const n = Number(step.opts[name]);
  if (!Number.isInteger(n) || n < 1) throw new AwError('bad_request', `${name}= must be a whole number from 1`);
  return Math.min(hi, n);
}

/** The same call with some options changed: what the agent is told to run next. */
export function again(step: Step, change: Record<string, Arg>): string {
  const q = (a: Arg) => (typeof a === 'string' ? `'${a.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : String(a));
  const opts = { ...step.opts, ...change };
  return `${step.verb}(${[...step.args.map(q), ...Object.entries(opts).filter(([k]) => !k.startsWith('_') && k !== 'confirm').map(([k, v]) => `${k}=${q(v)}`)].join(', ')})`;
}

/** New requests stop this long after the step began, so a call ends with a report and not with a timeout. */
export const WORK_MS = 55_000;

/** What this session's requests call themselves: the browser's own name while the page is open in one. */
async function userAgent(rc: RunCtx): Promise<string> {
  if (rc.isLive() && rc.page.tier !== 'ghost') {
    try {
      const ua = JSON.parse((await rc.live({ do: 'probe', what: 'pictures', args: { ua: true } })).value ?? '""');
      if (typeof ua === 'string' && /^[\x20-\x7e]{1,400}$/.test(ua)) return ua;
    } catch {}
  }
  return rc.ctx.userAgent;
}

function viaWire(rc: RunCtx): void {
  // a SOCKS proxy is only spoken by the browser: going around it would show the site another address
  if (rc.rt.opts.defaultEngine === 'chrome') throw new AwError('unsupported', 'download() does not go through a SOCKS proxy', 'use an HTTP proxy (AGENTSURF_PROXY=http://…), or click() the download link in the browser');
}

async function allowed(rc: RunCtx, w: Want): Promise<void> {
  const u = new URL(w.url);
  if (w.typed) await rc.outflow(u.pathname + u.search, u.origin);
  const v = await rc.guard.checkStep({ verb: 'open', origin: rc.rec.page && /^https?:/.test(rc.rec.page.url) ? new URL(rc.rec.page.url).origin : undefined, dest: w.url, method: 'GET' });
  if (!v.ok) throw new AwError('policy', v.reason);
  if (v.warn) rc.note(v.warn);
}

/** The largest file, or the next best one when a link to the "full size" opened a page about the picture instead. */
async function fetchWant(rc: RunCtx, w: Want, dir: string, ua: string, maxBytes?: number): Promise<SavedFile> {
  await allowed(rc, w);
  try {
    return await fetchFile(rc, { url: w.url, referer: w.referer, dir, picture: w.picture, userAgent: ua, maxBytes });
  } catch (e) {
    if (!w.spare || e instanceof RateLimited || !(e instanceof AwError) || (e.code !== 'blocked' && e.code !== 'net') || rc.ctx.signal?.aborted) throw e;
    await allowed(rc, { ...w, url: w.spare });
    return await fetchFile(rc, { url: w.spare, referer: w.referer, dir, picture: w.picture, userAgent: ua, maxBytes }).catch(() => {
      throw e;
    });
  }
}

async function download(rc: RunCtx, step: Step, env: Env): Promise<void> {
  const t0 = Date.now();
  viaWire(rc);
  if (step.opts.to !== undefined && typeof step.opts.to !== 'string') throw new AwError('bad_request', "to= is a folder: download(images=1, to='pics')");
  // refused folders are refused before anything is asked of the site
  const dir = targetDir(env, rc.rec.id, str(step.opts.to) || undefined);
  const cap = countOf(step, ['max', 'n'], 30, 200);
  const from = countOf(step, ['from'], 1, 1_000_000);
  const delay = delayOf(step, 250);
  const list = await wanted(rc, step);
  if (!list.length) throw new AwError('bad_request', 'no pictures to download here', "images(all=1) lists what the page has; pictures that load as you scroll: scroll('bottom') first");
  if (from > list.length) throw new AwError('bad_request', `there are only ${list.length} files here: from=${from} is past the end`);
  if (rc.rec.own) rc.note("the user's own browser keeps its cookies to itself: these files are fetched without its sign-in");
  const ua = await userAgent(rc);
  const store = rc.rt.deps.store;
  const key = hash(dir) + hash('#' + dir);
  const kept: Kept = (await store.get<Kept>(NS, key).catch(() => undefined)) ?? {};
  const where = new Map(Object.entries(kept).map(([name, x]) => [x.u, name]));

  const good: string[] = [];
  const bad: string[] = [];
  let saved = 0;
  let had = 0;
  let asked = 0;
  let refused = 0;
  let stop = '';
  let first: AwError | undefined;
  let i = from - 1;
  for (; i < list.length; i++) {
    const w = list[i];
    const id = hash(w.url) + hash('#' + w.url);
    const name = where.get(id);
    if (name !== undefined) {
      const path = join(dir, name);
      try {
        if (existsSync(path) && statSync(path).size === kept[name].b) {
          had++;
          good.push(`${name} already there`);
          continue;
        }
      } catch {}
    }
    if (asked >= cap) stop = `${cap} files per call`;
    else if (Date.now() - t0 > WORK_MS) stop = 'time is up for this call';
    else if (refused >= 5) stop = 'the site refused the last 5';
    if (stop) break;
    if (asked && delay) await sleep(delay, undefined, { signal: rc.ctx.signal }).catch(() => {});
    if (rc.ctx.signal?.aborted) {
      stop = 'the call ran out of time';
      break;
    }
    asked++;
    try {
      const f = await fetchWant(rc, w, dir, ua);
      refused = 0;
      if (f.had) had++;
      else saved++;
      const base = basename(f.path);
      kept[base] = { u: id, b: f.bytes };
      good.push(`${base} ${f.w ? `${f.w}x${f.h} ` : ''}${f.type} ${formatBytes(f.bytes)}${f.had ? ' already there' : ''}`);
    } catch (e) {
      const err = e instanceof AwError ? e : new AwError('internal', (e as Error).message);
      if (err instanceof RateLimited || rc.ctx.signal?.aborted) {
        stop = err.message;
        first ??= err;
        break;
      }
      first ??= err;
      refused = err.code === 'blocked' ? refused + 1 : 0;
      bad.push(`✗ ${clip(w.url, 200)}: ${err.message}`);
    }
  }
  const names = Object.keys(kept);
  for (const n of names.slice(0, Math.max(0, names.length - 3000))) delete kept[n];
  if (saved || had) await store.set(NS, key, kept, rc.rt.opts.sessionTtlSec).catch(() => {});
  rc.rt.count('downloads', saved);

  const rest = list.length - i;
  const tail = stop ? [`stopped before file ${i + 1} of ${list.length} (${stop}); ${rest} left: ${again(step, { from: i + 1 })}`] : [];
  if (list.length === 1 && first && !saved && !had) throw first;
  const head = [saved ? `saved ${plural(saved, 'file')}` : '', had ? `${had} already there` : '', bad.length ? `${bad.length} failed` : ''].filter(Boolean).join(', ') || 'nothing saved';
  const lines: string[] = [];
  let room = rc.remaining - estimateTokens(tail.join('') + dir) - 60;
  let more = 0;
  // what went wrong is what the agent has to act on: it comes first
  for (const l of [...bad, ...good]) {
    const est = estimateTokens(l) + 1;
    if (est > room) more++;
    else {
      room -= est;
      lines.push(l);
    }
  }
  rc.emit([`${head}, in ${dir}:`, ...lines, ...(more ? [`… +${more} more`] : []), ...tail].join('\n'));
  if (!saved && !had) throw first ?? new AwError('net', 'nothing was saved');
}

// ───────────────────────────── shot ─────────────────────────────

const pictureOnly = (rc: RunCtx, step: Step): boolean =>
  step.args.length === 1 && typeof step.args[0] === 'number' && !!rc.refs.get(step.args[0])?.pic && !['save', 'annotate', 'widths', 'pdf', 'full', 'path', 'file', 'to'].some((k) => truthy(step.opts[k]));

/** shot(12) of a picture images() numbered: the file itself, since the browser is given a blank in its place */
async function shotPicture(rc: RunCtx, step: Step, env: Env): Promise<void> {
  viaWire(rc);
  const n = step.args[0] as number;
  if (rc.files) {
    const f = await fetchWant(rc, wantOf(rc, rc.refs.get(n)!, n), targetDir(env, rc.rec.id), await userAgent(rc));
    rc.emit(`saved ${f.path}${f.w && f.h ? ` (${f.w}x${f.h})` : ''}`);
    if (rc.files === 'only') return;
  }
  const dir = mkdtempSync(join(tmpdir(), 'agentsurf-pic-'));
  try {
    const f = await fetchWant(rc, wantOf(rc, rc.refs.get(n)!, n), dir, await userAgent(rc), 5 * 1024 * 1024);
    if (!/^image\/(?:png|jpeg|gif|webp)$/.test(f.type)) throw new AwError('unsupported', `${f.type} cannot be shown here`, `download(${n}) saves it`);
    rc.images.push({ mime: f.type, data: readFileSync(f.path).toString('base64') });
    rc.note(`picture ${n} attached (${f.w ? `${f.w}x${f.h}, ` : ''}${formatBytes(f.bytes)})`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
