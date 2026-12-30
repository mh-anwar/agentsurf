import { lstatSync, readFileSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { findBrowser } from '../engines/chrome/launch.ts';
import { shellPath, writeExample } from '../starter.ts';
import { createContact } from './contact.ts';
import { probeEncoder } from './encoder.ts';
import { narrationTrack } from './narration.ts';
import { assertCaptureEnabled } from './page.ts';
import { render } from './run.ts';
import { prepareSource } from './source.ts';
import { parseTimeline, settings, stillFrame } from './timeline.ts';

const HELP = `agentsurf capture <page.html | loopback URL> --out video.mp4 [options]
agentsurf capture --example [directory]    create a page, timeline and visual studio
agentsurf capture --schema                 print the JSON Schema for timeline files
agentsurf capture --check                  check for Chromium and FFmpeg with libx264

  --timeline FILE   JSON array in seconds, in time order. Example:
                    [{"at":0,"down":"ArrowRight"},{"at":2,"up":"ArrowRight"},
                     {"at":2,"press":"Space"},{"at":3.5,"click":[120,80]}]
  --duration SEC    length in seconds, rounded up to whole frames (default 6, max 300)
  --fps N           frames per second (default 24, range 1–60)
  --size WxH        even viewport dimensions (default 1280x720, up to 4K)
  --seed N          repeatable Math.random, 0–4294967295 (default 1)
  --show-inputs     show pressed keys and click locations in the recording
  --report FILE     interactive .html contact sheet for reviewing the MP4 offline
  --narration FILE  add a local WAV or MP3 voice track, padded or trimmed to fit
  --still SEC       sample one frame at this time. Use --out file.jpg, no FFmpeg needed
  --frame N         select the exact zero-based frame shown in a report, with --out file.jpg
  --dry-run         validate inputs and print the plan without opening a browser
  --json            return a single JSON object

  agentsurf capture --example
  agentsurf capture agentsurf-capture/index.html --timeline agentsurf-capture/timeline.json --out reef.mp4

For trusted local pages only. Use same-origin assets. An HTML file outside the
working directory or AGENTSURF_FILES opens without its sibling assets. The clock advances frame by
frame for page scripts. Network responses and media playback can still vary.
Video is silent unless you add narration. Outputs are never replaced.`;

function timeline(path: string | undefined): unknown {
  if (!path) return [];
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('--timeline needs a regular file of at most 1 MiB');
  const text = readFileSync(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON in --timeline. Use an array like [{"at":0,"press":"Space"}]');
  }
}

function flags(args: string[]) {
  const result = parseArgs({
    args, allowPositionals: true, tokens: true,
    options: {
      help: { type: 'boolean', short: 'h' }, example: { type: 'boolean' }, schema: { type: 'boolean' }, check: { type: 'boolean' },
      json: { type: 'boolean' }, 'show-inputs': { type: 'boolean' }, 'dry-run': { type: 'boolean' },
      out: { type: 'string' }, report: { type: 'string' }, narration: { type: 'string' }, timeline: { type: 'string' }, size: { type: 'string' },
      duration: { type: 'string' }, fps: { type: 'string' }, seed: { type: 'string' }, still: { type: 'string' }, frame: { type: 'string' },
    },
  });
  const seen = new Set<string>();
  for (const token of result.tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new Error(`Repeated --${token.name}`);
    if (!String(token.value ?? 'true').trim()) throw new Error(`Missing value for --${token.name}`);
    seen.add(token.name);
  }
  const { values: v, positionals } = result;
  if (v.example || v.check || v.schema) {
    seen.delete('json');
    const option = v.example ? '--example' : v.schema ? '--schema' : '--check';
    if (seen.size !== 1 || positionals.length > (v.example ? 1 : 0)) throw new Error(`Use ${option} on its own or with --json`);
  }
  return { v, source: positionals[0], count: positionals.length };
}

export async function captureCommand(args: string[]): Promise<number> {
  const json = args.includes('--json');
  const print = (data: object, message: string) => console.log(json ? JSON.stringify(data) : message);
  let code = 2;
  const abort = new AbortController();
  const cancel = () => abort.abort(new Error('Capture cancelled'));
  try {
    const { v, source, count } = flags(args);
    if (v.help || !args.length) {
      print({ ok: true, help: HELP }, HELP);
      return 0;
    }
    if (v.schema) {
      const { timelineSchema } = await import('./schema.ts');
      console.log(JSON.stringify(timelineSchema, null, 2));
      return 0;
    }
    if (v.example) {
      const dir = source ?? 'agentsurf-capture';
      if (!dir.trim() || dir.startsWith('-')) throw new Error('Choose a directory name without a leading dash');
      code = 1;
      const { exampleHtml, exampleTimeline } = await import('./example.ts');
      const { studioHtml } = await import('./studio.ts');
      const throughNpx = process.env.npm_command === 'exec';
      writeExample(dir, { 'index.html': exampleHtml, 'timeline.json': exampleTimeline, 'studio.html': studioHtml(throughNpx) });
      const cli = throughNpx ? 'npx --offline -y agentsurf' : 'agentsurf';
      print({ ok: true, directory: resolve(dir) }, `Created index.html, timeline.json and studio.html in ${dir}. Open studio.html to record your own take.\n\n  cd ${shellPath(dir)}\n  ${cli} capture index.html --timeline timeline.json --out reef.mp4`);
      return 0;
    }
    if (v.check) {
      code = 1;
      assertCaptureEnabled();
      const chrome = !!findBrowser();
      const ffmpeg = await probeEncoder();
      const ok = chrome && ffmpeg.available;
      print({ ok, chrome, ffmpeg }, [
        chrome ? 'Chrome found' : 'Install Chromium or set AGENTSURF_CHROME to the executable.',
        ffmpeg.available ? 'FFmpeg with libx264 found' : ffmpeg.hint,
      ].join('\n'));
      return ok ? 0 : 1;
    }
    if (count !== 1 || !v.out) throw new Error('Provide one local page and --out video.mp4. See agentsurf capture --help');
    const config = settings(v);
    if (v.frame !== undefined && v.still !== undefined) throw new Error('Choose either --frame N or --still SEC');
    const still = v.still === undefined ? (v.frame === undefined ? undefined : Number(v.frame)) : stillFrame(v.still, config);
    if (still !== undefined && (!Number.isInteger(still) || still < 0 || still >= config.frames)) {
      throw new Error(`--frame needs an integer from 0 through ${config.frames - 1}`);
    }
    if (still === undefined && !/\.mp4$/i.test(v.out)) throw new Error('Use --out video.mp4');
    if (still !== undefined && !/\.jpe?g$/i.test(v.out)) throw new Error('Use --out frame.jpg with --still or --frame');
    if (still !== undefined && v.narration) throw new Error('--narration needs MP4 output. Remove --still or --frame');
    if (still !== undefined && v.report) throw new Error('--report needs MP4 output. Remove --still or --frame');
    const inputs = parseTimeline(timeline(v.timeline), config);
    code = 1;
    const { getUrl, warning } = prepareSource(source);
    if (warning && !json) console.error('agentsurf capture: ' + warning);
    if (lstatSync(v.out, { throwIfNoEntry: false })) throw new Error(`Output already exists: ${v.out}. Choose another filename.`);
    const duration = config.frames / config.fps;
    const narration = v.narration ? narrationTrack(v.narration, duration) : undefined;
    if (v.report && (resolve(v.report).startsWith(resolve(v.out) + sep) || resolve(v.out).startsWith(resolve(v.report) + sep))) {
      throw new Error('The report and video must be separate files. Neither can be the other file’s directory');
    }
    const contact = v.report ? createContact({ ...config, inputs, path: v.report, video: v.out }) : undefined;
    const at = still === undefined ? undefined : still / config.fps;
    const plan = {
      ok: true, ...config, duration, events: inputs.length, at, frame: still, warning, narration: !!narration,
      showInputs: !!v['show-inputs'], report: v.report ? resolve(v.report) : undefined, path: resolve(v.out),
    };
    const description = `${config.width}×${config.height} · ${at === undefined ? `${config.frames} frames at ${config.fps} fps (${+duration.toFixed(4)}s)` : `still at ${+at.toFixed(4)}s`} · ${inputs.length} inputs`;
    if (v['dry-run']) {
      print({ ...plan, dryRun: true }, `${description}\nWould write ${plan.path}`);
      return 0;
    }
    assertCaptureEnabled();
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
    let last = 0;
    const progress = (done: number, total: number) => {
      if (json || !process.stderr.isTTY || Date.now() - last < 1000) return;
      last = Date.now();
      process.stderr.write(`\rCapturing frame ${done}/${total}…`);
    };
    try {
      const output = await render({
        ...config, url: await getUrl(), inputs, still, narration, showInputs: plan.showInputs,
        sample: contact?.sample, out: v.out, signal: abort.signal, progress,
      });
      if (last) process.stderr.write('\r\x1b[K');
      if (contact) {
        try {
          await contact.save();
        } catch (error) {
          throw new Error(`Saved ${output.path}, but the report failed: ${(error as Error).message}`);
        }
      }
      const report = plan.report ? `\nReview ${plan.report}` : '';
      print({ ...plan, ...output }, `${description}\nSaved ${output.path} (${output.bytes} bytes)${report}`);
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
    }
    return 0;
  } catch (error) {
    const message = abort.signal.aborted ? 'Capture cancelled' : (error as Error).message;
    if (json) console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(`agentsurf capture: ${message}`);
    return abort.signal.aborted ? 130 : code;
  }
}
