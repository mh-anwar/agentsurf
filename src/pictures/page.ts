// The pictures of the page a session is on, wherever that page lives: worked out from the HTML just fetched, from the
// same address fetched once more when the page was opened in an earlier call, or from the live DOM of a script engine.

import type { RunCtx } from '../runtime.ts';
import { AwError, type Page } from '../types.ts';
import type { RawPictures } from './find.ts';
import { pickPictures, type Picked } from './pick.ts';

/** Pages read over plain HTTP in this run, and how to get at their pictures (the parsed HTML goes when the page does). */
const held = new WeakMap<Page, () => RawPictures>();

export function keepPictures(page: Page, pictures: () => RawPictures): void {
  held.set(page, pictures);
}

const EMPTY: RawPictures = { base: '', items: [] };

export async function picturesOf(rc: RunCtx): Promise<Picked> {
  const p = rc.page;
  if (!/^https?:/.test(p.url)) return pickPictures(EMPTY, p.url);
  if (rc.isLive()) {
    await rc.ensureLive();
    // lightpanda has a DOM but no layout: sizes and computed styles are made up there
    const res = await rc.live({ do: 'probe', what: 'pictures', args: { layout: p.tier !== 'lightpanda' } });
    let raw: RawPictures = EMPTY;
    try {
      raw = JSON.parse(res.value ?? 'null') ?? EMPTY;
    } catch {}
    return pickPictures(raw, rc.page.url);
  }
  let get = held.get(p);
  if (!get) {
    if (p.method !== 'GET') throw new AwError('unsupported', 'this page is the answer to a form, and its HTML is no longer held', 'send the form again with images() in the same call');
    const loaded = await rc.engine('wire').open(rc.ctx, { url: p.url });
    rc.fetches++;
    get = loaded.pictures;
    if (get) held.set(p, get);
  }
  return pickPictures(get?.() ?? EMPTY, p.url);
}
