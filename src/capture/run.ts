import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { advanceSource, clockSource, seekSource } from './clock.ts';
import { openEncoder } from './encoder.ts';
import { overlaySource, overlayFrame } from './overlay.ts';
import { openCapturePage } from './page.ts';
import type { Narration } from './narration.ts';
import type { Input, Settings } from './timeline.ts';

interface Options extends Settings {
  url: string;
  inputs: Input[];
  out: string;
  still?: number;
  showInputs?: boolean;
  narration?: Narration;
  signal: AbortSignal;
  sample?: (index: number, jpeg: Buffer) => void;
  progress?: (completed: number, total: number) => void;
}

type Page = Awaited<ReturnType<typeof openCapturePage>>;

async function dispatch(page: Page, input: Input) {
  if (input.action === 'click') return page.click(input.x, input.y);
  if (input.action !== 'up') await page.key(input.key, true);
  if (input.action !== 'down') await page.key(input.key, false);
}

/** Even a still runs every animation frame up to its sample. Skip the expensive intermediate screenshots. */
export async function render(options: Options): Promise<{ path: string; bytes: number }> {
  const { url, out, width, height, fps, frames, seed, inputs, still, signal, progress } = options;
  const encoder = still === undefined ? await openEncoder({ out, width, height, fps, signal, narration: options.narration }) : undefined;
  let page: Page | undefined;
  try {
    page = await openCapturePage({ url, width, height, preload: clockSource(seed), signal });
    if (options.showInputs) await page.evaluate(overlaySource());
    const total = still === undefined ? frames : still + 1;
    let next = 0;
    for (let frame = 0; frame < total; frame++) {
      signal.throwIfAborted();
      const before = next;
      const ms = frame * 1000 / fps;
      while (next < inputs.length && inputs[next].at * fps <= frame + 1e-9) {
        const input = inputs[next++];
        await page.evaluate(seekSource(Math.min(ms, input.at * 1000)));
        await dispatch(page, input);
      }
      await page.evaluate(advanceSource(ms));
      if (options.showInputs) await page.evaluate(overlayFrame(ms, inputs.slice(before, next)));
      if (encoder) {
        const jpeg = await page.frame();
        await encoder.write(jpeg);
        options.sample?.(frame, jpeg);
      }
      progress?.(frame + 1, total);
    }
    if (encoder) return await encoder.finish();
    const jpeg = await page.frame();
    signal.throwIfAborted();
    const path = resolve(out);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, jpeg, { flag: 'wx' });
    return { path, bytes: jpeg.length };
  } finally {
    await Promise.allSettled([page?.close(), encoder?.abort()]);
  }
}
