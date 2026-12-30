# Record a local demo

Use `agentsurf capture` to turn a trusted HTML page and a list of timed inputs into an
MP4. You can also preview one frame, add a voice recording or save an offline contact
sheet. This is a CLI command. For an animated GIF of an existing browser session, use
[`record()`](GUIDE.md#screenshots) instead.

## Try Lantern Reef

The example is an animated underwater scene. Hold the right arrow to accelerate and
tap Space to send out a sonar pulse.

```sh
agentsurf capture --example
cd agentsurf-capture
agentsurf capture --check
agentsurf capture index.html --timeline timeline.json --still 2 --out preview.jpg
agentsurf capture index.html --timeline timeline.json --out reef.mp4 --report reef.html
```

Open `reef.html` to inspect the take. Its timeline jumps to the first sampled image
at or after each input. The contact sheet embeds up to twelve frames and works offline.
Keep the MP4 next to the HTML file for the video link. Each new take needs a fresh
output name. Existing files are never replaced.

Open `studio.html` for a six-second rehearsal. Select **Record take**, hold **Boost**
and tap **Sonar**. Scrub the timeline or replay the result. **Save JSON** downloads
`take.json`. Place it beside `index.html` and use `--timeline take.json` for the next
render. The studio contains its own copy of the original scene. Edits to
`index.html` affect CLI renders only.

![Lantern Reef studio with Boost and Sonar inputs on the timeline](images/studio.jpg)

The page and timeline are editable. Run `--example "another take"` from the parent
directory to get a clean copy. You can also point the command at your own app.

```sh
agentsurf capture ./game/index.html --duration 45 --fps 30 --size 1920x1080 \
  --timeline race.json --show-inputs --out race.mp4
agentsurf capture http://127.0.0.1:3000/demo --duration 45 --timeline tour.json \
  --narration voice.wav --report tour.html --out tour.mp4
```

The first example renders 1,350 frames. Rendering can take longer than playback.
Try `--dry-run --json` first to validate the plan without starting the browser,
running an encoder or creating output files.

## Write the timeline

Use an array of events in chronological order. Set `at` in seconds since the first
frame. Events with the same timestamp run in file order.

```json
[
  { "at": 0,    "click": [160, 80] },
  { "at": 0.25, "down": "ArrowRight" },
  { "at": 1.25, "press": "Space" },
  { "at": 2,    "up": "ArrowRight" }
]
```

- **click** uses viewport coordinates in CSS pixels, measured from the top left.
- **down** starts holding one key. **up** releases it. Keys may overlap. Use separate
  events to hold Shift or another modifier. A key can stay down until the end.
- **press** sends a key down and up immediately. Use a held key for apps that inspect
  keyboard state once per frame.
- **--show-inputs** draws keycaps and click rings into the actual images. Leave it off
  when the recording should show only the page. Use synthetic input. Keys become
  visible to anyone who sees the recording or the sampled images.

A capture starts at frame zero. At 24 fps a six-second take has 144 frames, with
the last at 143/24 seconds. An input after that sample cannot appear on screen.
Increase `--duration` to include it. Between frames, the clock runs timers up to each
input time, dispatches the input, then advances to the next animation frame. A
`--still 2.02` preview at 24 fps shows the frame at 2 seconds. It replays all earlier
inputs and animation callbacks without encoding the earlier images. To replay an
exact sample from the report, use its frame number with `--frame 26 --out sample.jpg`
and the original timeline, frame rate and duration.

A timeline may contain up to 10,000 events in a file up to 1 MiB. To get completion
and validation in an editor, use the [timeline schema](capture-timeline.schema.json)
or save a local copy with `agentsurf capture --schema > capture-timeline.schema.json`.
In VS Code, add this mapping to the project's JSON settings.

```json
{ "json.schemas": [{ "fileMatch": ["**/timeline.json"], "url": "./capture-timeline.schema.json" }] }
```

## Settings and requirements

| Option | Default | What it controls |
| --- | --- | --- |
| `--duration` | 6 | Seconds above zero and up to 300. Fractions round up to a whole frame. |
| `--fps` | 24 | Integer from 1 through 60. |
| `--size` | 1280x720 | Even dimensions, including portrait. Each side is at most 3840 pixels and the total is at most 3840 × 2160 pixels. |
| `--seed` | 1 | Integer from 0 through 4294967295 for the page's `Math.random()`. |
| `--out` | required | A new MP4 or, with `--still SEC`, a JPEG file. |
| `--report` | off | New HTML contact sheet for an MP4. Review images before sharing. |
| `--narration` | silent | Local WAV or MP3 voice recording, at most 256 MiB. It starts at zero and is trimmed or padded with silence to fit. Page audio is excluded. |
| `--json` | off | One structured result on stdout, including the actual frame count, duration and output path. |

The browser must support sandboxed Chrome or Chromium. Set `AGENTSURF_CHROME` to its
executable if discovery misses it. A still needs no encoder. MP4 output requires
FFmpeg with libx264, plus AAC for narration. Set `AGENTSURF_FFMPEG` to a local
executable if needed. `--check` looks for Chrome and checks the video encoder.
Recordings use H.264 and yuv420p. The encoder streams frames and publishes the
completed video with a hard link. Choose a local filesystem with hard-link support
for the video and report.

## What repeats and what can change

- Capture starts with a clean browser profile, an empty session and a fixed clock
  on the main page. Scripts using `requestAnimationFrame`, ordinary timers,
  `performance.now()`, `Date.now()` and seeded `Math.random()` can replay their timing
  independently of encoding speed. A step stops after 4,096 callbacks to catch runaway timers.
- Keep assets local and render from the animation timestamp. Workers, network
  responses, secure random values, media playback and platform font rendering can
  still vary. Same-origin frames share the capture clock. Cross-origin frames and custom
  animation timelines are unsupported. Avoid relying on exact pixels across operating systems.
- Use one document. History and fragment changes work. Reloading, opening a popup,
  displaying a blocking dialog or replacing the document interrupts the recording.
  A missing script or stylesheet can also stop the take. Verify the page's relative
  paths and try a still first.

## Local access

Use only trusted pages and test data. The page can run scripts and send requests
to its own server, including writes. Capture has no approval prompts. It requires
local mode, interaction permission and private address access. Host allow and deny
lists apply. Browser requests for direct page resources are restricted to the
initial loopback origin. This is not a network isolation boundary for arbitrary code.

A local HTML file under the working directory or an `AGENTSURF_FILES` root can load
visible files in its own folder and subfolders. Put the demo in a dedicated
directory. A visible file elsewhere opens by itself. For a bundled app using
root-relative assets, pass the loopback address of its development server. Keep
credentials out of URLs, timelines and screenshots.
