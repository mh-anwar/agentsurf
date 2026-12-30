// A single throw-away Chrome page for trusted local captures. Request interception applies to
// direct page loads and resources, not to every possible network channel a browser can use.
import { launch } from '../engines/chrome/launch.ts';
import { chordEvents, MOD, parseChord } from '../engines/chrome/keys.ts';

interface Options {
  url: string;
  width: number;
  height: number;
  preload: string;
  signal?: AbortSignal;
}

interface CapturePage {
  evaluate(source: string): Promise<unknown>;
  key(key: string, down: boolean): Promise<void>;
  click(x: number, y: number): Promise<void>;
  frame(): Promise<Buffer>;
  close(): Promise<void>;
}

// A description or stack can contain the source URL (including its random local-file path),
// page content and arbitrary user data. Keep only a known error class and source coordinates.
function scriptFailure(details: { lineNumber: number; columnNumber: number; exception?: { className?: string; description?: string } }) {
  const error = details.exception;
  for (const kind of ['timer', 'callback']) {
    if (error?.description?.startsWith(`Error: Capture ${kind} limit exceeded (4096 per step)`)) {
      return `Capture ${kind} limit exceeded (4096 per step)`;
    }
  }
  const name = ['Error', 'TypeError', 'ReferenceError', 'SyntaxError', 'RangeError', 'URIError', 'EvalError', 'AggregateError', 'DOMException']
    .find(n => n === error?.className);
  const location = Number.isInteger(details.lineNumber) && details.lineNumber >= 0
    ? ` at line ${details.lineNumber + 1}, column ${details.columnNumber + 1}` : '';
  return `Uncaught JavaScript ${name ?? 'error'}${location} in the capture page`;
}

const essential = (type: string) => type === 'Script' || type === 'Stylesheet';
// A successful HTTP response can still be rejected (for example, HTML returned for an ES
// module). Observe browser-generated resource errors in an isolated world with no page globals.
const assetWorld = 'agentsurf.capture.assets';
const assetBinding = 'captureAssetFailure';
const observeAssets = `addEventListener('error', event => {
  if (!event.isTrusted) return;
  const node = event.target;
  if (node instanceof HTMLScriptElement && node.src) ${assetBinding}('Script');
  if (node instanceof HTMLLinkElement && node.relList.contains('stylesheet')) ${assetBinding}('Stylesheet');
}, true)`;

export function captureUrl(input: string): URL {
  const url = URL.parse(input);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password ||
      !/^(?:localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname)) {
    throw new Error('Capture needs a loopback HTTP or HTTPS URL without credentials');
  }
  return url;
}

export function assertCaptureEnabled(): void {
  const disabled = /^(1|true|yes|on)$/i.test(process.env.AGENTSURF_NO_BROWSER ?? '') ? 'AGENTSURF_NO_BROWSER'
    : /^(0|off)$/i.test(process.env.AGENTSURF_CHROME_ENGINE ?? '') ? 'AGENTSURF_CHROME_ENGINE' : undefined;
  if (disabled) throw new Error(`Capture requires Chrome, disabled by ${disabled}`);
}

export async function openCapturePage({ url, width, height, preload, signal }: Options): Promise<CapturePage> {
  signal?.throwIfAborted();
  const target = captureUrl(url);
  assertCaptureEnabled();
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0)) {
    throw new Error('Capture width and height must be positive integers');
  }
  // Keep Chrome's own frame pump running for CSS/WAAPI lifecycle events. Native smooth scrolling,
  // however, would place a click differently depending on how long encoding the previous frames took.
  const browser = await launch({
    noSandbox: false, launchTimeoutMs: 10_000, args: ['--no-proxy-server', '--disable-smooth-scrolling'],
  });
  const { cdp } = browser;
  cdp.defaultTimeoutMs = 10_000;
  let closing: Promise<void> | undefined;
  let failure: Error | undefined;
  function close() {
    signal?.removeEventListener('abort', abort);
    return closing ??= browser.close();
  }
  function abort() {
    void close().catch(() => {});
  }
  function fail(message: string) {
    failure ??= new Error(message);
    abort();
  }
  function check() {
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (closing) throw new Error('Capture page is closed');
  }
  signal?.addEventListener('abort', abort, { once: true });
  try {
    check();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const page = cdp.session(sessionId);
    async function send(method: string, params: Record<string, unknown>) {
      check();
      try {
        return await page.send(method, params);
      } finally {
        // Closing the pipe rejects pending calls. Keep the actual failure or abort reason.
        check();
      }
    }

    await page.send('Page.enable');
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 0 });
    const { frameTree } = await page.send('Page.getFrameTree');
    const main = frameTree.frame.id;
    const sameOrigin = (input: string) => {
      const url = URL.parse(input);
      return url?.origin === target.origin && url.protocol === target.protocol && !url.username && !url.password;
    };
    const blocked = 'Capture navigation left the allowed loopback origin';
    const replaced = 'Capture requires a single document. Page navigation or reload would reset the capture clock';
    let documentId: string | undefined;
    let mainContext: number | undefined;
    page.on('Runtime.executionContextCreated', ({ context }) => {
      if (context.auxData?.isDefault && context.auxData.frameId === main) mainContext = context.id;
    });
    page.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      if (mainContext && exceptionDetails.executionContextId && exceptionDetails.executionContextId !== mainContext) return;
      fail(scriptFailure(exceptionDetails));
    });
    page.on('Runtime.bindingCalled', ({ name, payload }) => {
      if (name === assetBinding && essential(payload)) fail(`Capture ${payload.toLowerCase()} failed to load`);
    });
    page.on('Page.windowOpen', () => fail('Capture requires one page and cannot open a popup'));
    page.on('Page.javascriptDialogOpening', () => fail('A JavaScript dialog interrupted capture'));
    page.on('Inspector.targetCrashed', () => fail('The capture page crashed'));
    page.on('Page.frameRequestedNavigation', ({ frameId, url, reason }) => {
      if (frameId !== main) return;
      if (!sameOrigin(url)) fail(blocked);
      else if (documentId && reason === 'reload') fail(replaced);
    });
    page.on('Page.documentOpened', ({ frame }) => {
      if (documentId && frame.id === main) fail(replaced);
    });
    page.on('Page.frameNavigated', ({ frame }) => {
      if (frame.parentId || frame.loaderId === frameTree.frame.loaderId) return;
      if (!frame.unreachableUrl && !sameOrigin(frame.url)) return fail(blocked);
      if (documentId && frame.loaderId !== documentId) return fail(replaced);
      documentId = frame.loaderId;
    });
    page.on('Network.responseReceived', ({ type, frameId, response }) => {
      if (response.status < 400) return;
      if (type === 'Document' && frameId === main) fail(`Capture page returned HTTP ${response.status}`);
      if (essential(type)) fail(`Capture ${type.toLowerCase()} failed to load (HTTP ${response.status})`);
    });
    page.on('Network.loadingFailed', ({ type, canceled }) => {
      if (essential(type) && !canceled) fail(`Capture ${type.toLowerCase()} failed to load`);
    });
    page.on('Fetch.requestPaused', ({ requestId, request, resourceType, frameId }) => {
      const allow = sameOrigin(request.url);
      if (!allow && resourceType === 'Document') return fail(blocked);
      if (!allow && essential(resourceType)) return fail(`Capture blocked a cross-origin ${resourceType.toLowerCase()}. Use same-origin assets`);
      // Initial HTTP redirects precede the first commit. History and fragment changes do not fetch documents.
      if (documentId && resourceType === 'Document' && frameId === main) return fail(replaced);
      const reply = allow
        ? page.send('Fetch.continueRequest', { requestId })
        : page.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      // Chrome discards the interception id when the page cancels a request.
      void reply.catch(() => {});
    });
    await Promise.all([
      page.send('Runtime.enable'),
      page.send('Runtime.addBinding', { name: assetBinding, executionContextName: assetWorld }),
      page.send('Page.addScriptToEvaluateOnNewDocument', { source: observeAssets, worldName: assetWorld }),
      page.send('Network.enable'),
      page.send('Network.setBypassServiceWorker', { bypass: true }),
      page.send('Page.setLifecycleEventsEnabled', { enabled: true }),
      page.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] }),
      page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
      page.send('Page.addScriptToEvaluateOnNewDocument', { source: preload }),
    ]);
    await Promise.all([
      // A late load of the initial about:blank must not start the capture.
      page.once('Page.lifecycleEvent', {
        timeoutMs: 15_000,
        where: e => e.name === 'load' && e.frameId === main && e.loaderId !== frameTree.frame.loaderId,
      }),
      page.send('Page.navigate', { url: target.href }).then(({ errorText, isDownload }) => {
        if (errorText || isDownload) throw new Error(`Could not load capture page: ${errorText || 'download'}`);
      }),
    ]);
    async function evaluate(source: string): Promise<unknown> {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression: source, awaitPromise: true, returnByValue: true,
      });
      if (exceptionDetails) throw new Error(scriptFailure(exceptionDetails));
      return result.value;
    }
    // Trigger layout before asking for fonts. All deadlines use the host clock, even with JS time frozen.
    await evaluate('document.documentElement.offsetHeight; document.fonts.ready.then(() => true)');
    const held = new Set<keyof typeof MOD>();
    // Chrome can acknowledge input before reporting a rejected handler promise. Run a full
    // browser task (not just a microtask), independent of the page's frozen timer clock.
    const flushInput = () => evaluate(`new Promise(resolve => {
      const {port1, port2} = new MessageChannel();
      port1.onmessage = () => { port1.close(); port2.close(); resolve() };
      port2.postMessage(null);
    })`);
    return {
      evaluate,
      async key(spec, down) {
        if (spec.length > 1 && spec.includes('+')) throw new Error('Capture expects one key at a time');
        const name = parseChord(spec).key.key as keyof typeof MOD;
        const mods = [...held].filter(m => m !== name);
        const chord = parseChord([...mods, spec].join('+'));
        // The modifier events have already been dispatched. Select just the requested key transition.
        await send('Input.dispatchKeyEvent', chordEvents(chord)[chord.mods.length + (down ? 0 : 1)]);
        await flushInput();
        if (Object.hasOwn(MOD, name)) {
          if (down) held.add(name);
          else held.delete(name);
        }
      },
      async click(x, y) {
        if (!(x >= 0 && x < width && y >= 0 && y < height)) throw new Error('Click is outside the capture viewport');
        const at = { x, y, modifiers: [...held].reduce((bits, m) => bits | MOD[m], 0) };
        await send('Input.dispatchMouseEvent', { ...at, type: 'mouseMoved' });
        const left = { ...at, button: 'left', clickCount: 1 };
        await send('Input.dispatchMouseEvent', { ...left, type: 'mousePressed', buttons: 1 });
        await send('Input.dispatchMouseEvent', { ...left, type: 'mouseReleased', buttons: 0 });
        await flushInput();
      },
      async frame() {
        const { data } = await send('Page.captureScreenshot', {
          format: 'jpeg', quality: 92, fromSurface: true, captureBeyondViewport: false, optimizeForSpeed: true,
        });
        return Buffer.from(data, 'base64');
      },
      close,
    };
  } catch (error) {
    await close();
    signal?.throwIfAborted();
    throw failure ?? error;
  }
}
