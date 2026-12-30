import { parseChord } from '../engines/chrome/keys.ts';
import type { Input } from './timeline.ts';

type Cue = ['click', number, number] | ['down' | 'up' | 'press', string, string];
const names = new Map(Object.entries({
  ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Control: 'Ctrl', Escape: 'Esc', PageUp: 'PgUp', PageDown: 'PgDn', Insert: 'Ins', Delete: 'Del',
}));

function cue(input: Input): Cue {
  if (input.action === 'click') return ['click', input.x, input.y];
  // Match the physical key used by parseTimeline, even across aliases and case changes.
  const { key, code } = parseChord(input.key).key;
  const label = names.get(key) ?? (/^[a-z]$/.test(key) ? key.toUpperCase() : key);
  return [input.action, code || key, label];
}

// Serialized for the page's main world. Draw only timeline cues supplied by the
// host. Never listen for keystrokes or inspect the page's inputs.
function installOverlay() {
  const host = document.createElement('div');
  host.inert = true;
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;overflow:hidden!important;' +
    'pointer-events:none!important;contain:strict!important;z-index:2147483647!important;direction:ltr!important';
  const canvas = document.createElement('canvas');
  canvas.style.display = 'block';
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Input overlay needs a 2D canvas');
  host.attachShadow({ mode: 'closed' }).append(canvas);
  const { width, height } = canvas;
  const scale = Math.max(0.65, Math.min(width / 1080, height / 640, 2.5));
  const keys = new Map<string, { label: string; start: number; end: number }>();
  const rings: { x: number; y: number; start: number }[] = [];

  let stable = false;
  const draw = (ms: number, cues: Cue[]) => {
    // A held key can stay on screen for thousands of frames without repainting.
    if (stable && !cues.length && (host.isConnected || !keys.size)) return;
    // Start the effect on the first sampled frame after dispatch. Even a tap
    // between frames is visible at a low recording rate.
    for (const [action, id, label] of cues) {
      if (action === 'click') {
        rings.push({ x: id, y: label, start: ms });
        if (rings.length > 8) rings.shift();
      } else if (action === 'up') {
        const held = keys.get(id);
        if (held) held.end = Math.max(ms + 160, held.start + 440);
      } else {
        keys.delete(id);
        keys.set(id, { label, start: ms, end: action === 'down' ? Infinity : ms + 440 });
      }
    }
    while (rings.length && ms - rings[0].start >= 520) rings.shift();
    stable = !rings.length;
    for (const [id, key] of keys) {
      if (ms >= key.end) keys.delete(id);
      else if (key.end !== Infinity) stable = false;
    }
    if (!keys.size && !rings.length) {
      host.remove();
      return;
    }
    if (!host.isConnected) document.documentElement.append(host);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.scale(scale, scale);

    // Keep the most recent keys legible on small viewports and bound the
    // amount drawn if a timeline dispatches many simultaneous inputs.
    ctx.font = 'bold 18px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const caps = [...keys.values()].slice(-6).map(key => ({
      ...key, w: Math.max(46, Math.ceil(ctx.measureText(key.label).width) + 28),
    }));
    let total = caps.reduce((sum, key) => sum + key.w + 8, -8);
    while (caps.length > 1 && total > width / scale - 24) total -= caps.shift()!.w + 8;
    let x = Math.round((width / scale - total) / 2);
    const y = Math.round(height / scale - 70);
    for (const cap of caps) {
      ctx.globalAlpha = Math.min(1, (cap.end - ms) / 160);
      ctx.beginPath();
      ctx.roundRect(x, y, cap.w, 42, 10);
      ctx.shadowColor = 'rgba(0, 6, 20, 0.45)';
      ctx.shadowBlur = 8 * scale;
      ctx.shadowOffsetY = 3 * scale;
      ctx.fillStyle = 'rgba(12, 22, 37, 0.94)';
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.48)';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      const direction = ['→', '↓', '←', '↑'].indexOf(cap.label);
      if (direction === -1) {
        ctx.fillText(cap.label, x + cap.w / 2, y + 20);
      } else {
        // Font support and weight for arrows vary a lot between machines.
        ctx.save();
        ctx.translate(x + cap.w / 2, y + 20);
        ctx.rotate(direction * Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(-9, 0);
        ctx.lineTo(9, 0);
        ctx.moveTo(2, -7);
        ctx.lineTo(9, 0);
        ctx.lineTo(2, 7);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#fff';
        ctx.stroke();
        ctx.restore();
      }
      if (cap.end === Infinity) {
        ctx.beginPath();
        ctx.roundRect(x + 12, y + 35, cap.w - 24, 3, 1.5);
        ctx.fillStyle = '#6dffe4';
        ctx.fill();
      }
      x += cap.w + 8;
    }

    // Keep clicks visible even when the pointer is directly over a keycap.
    for (const ring of rings) {
      const age = (ms - ring.start) / 520;
      const radius = 11 + 23 * (1 - (1 - age) ** 2);
      ctx.globalAlpha = 1 - age ** 2;
      ctx.beginPath();
      ctx.arc(ring.x / scale, ring.y / scale, radius, 0, 2 * Math.PI);
      ctx.fillStyle = 'rgba(66, 231, 207, 0.15)';
      ctx.fill();
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(5, 21, 36, 0.6)';
      ctx.stroke();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#6dffe4';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ring.x / scale, ring.y / scale, 4, 0, 2 * Math.PI);
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(5, 21, 36, 0.75)';
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.fill();
    }
    ctx.restore();
  };
  Object.defineProperty(window, '__agentsurfDrawInputs', { value: draw });
}

/** Evaluate once after navigation. */
export function overlaySource(): string {
  return `(${installOverlay.toString()})()`;
}

/** Evaluate after the frame clock, passing only newly dispatched timeline events. */
export function overlayFrame(ms: number, inputs: Input[]): string {
  if (!Number.isFinite(ms) || ms < 0) throw new RangeError('Expected a non-negative finite capture time');
  const cues = JSON.stringify(inputs.map(cue)).replaceAll('<', '\\u003c');
  return `window.__agentsurfDrawInputs(${ms},${cues})`;
}
