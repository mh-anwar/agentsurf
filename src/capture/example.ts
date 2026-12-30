// Both files are editable after generation. The page also works directly from disk.
export const exampleTimeline = `[
  { "at": 0.5, "down": "ArrowRight" },
  { "at": 1.4, "press": "Space" },
  { "at": 2.4, "up": "ArrowRight" },
  { "at": 3.2, "down": "ArrowRight" },
  { "at": 4.2, "press": "Space" },
  { "at": 5.1, "up": "ArrowRight" }
]
`;

export const exampleHtml = String.raw`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lantern Reef · agentsurf</title>
<style>
  body { margin: 0; height: 100vh; display: grid; place-items: center; background: #06132a }
  canvas { display: block; width: min(100vw, 177.777778vh); aspect-ratio: 16/9 }
</style>
<canvas width="1280" height="720" role="img" aria-label="A yellow submarine explores Lantern Reef. Hold the right arrow to boost. Press Space to ping the jellyfish."></canvas>
<script>
'use strict';
const canvas = document.querySelector('canvas');
const c = canvas.getContext('2d', { alpha: false });
const { PI, sin, cos, exp, abs } = Math;
const wrap = (x, period) => x - period * Math.floor(x / period);
const seed = i => wrap(sin(i * 47.19 + 12.34) * 43758.5453, 1);

function path(d, fill, stroke, width = 1) {
  const p = new Path2D(d);
  if (fill) { c.fillStyle = fill; c.fill(p); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = width; c.stroke(p); }
}
function oval(x, y, rx, ry, color, angle = 0) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, angle, 0, PI * 2);
  c.fillStyle = color;
  c.fill();
}
function box(x, y, w, h, r, color) {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
  c.fillStyle = color;
  c.fill();
}
function gradient(g, colors) {
  colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
  return g;
}
function vertical(y, end, ...colors) {
  return gradient(c.createLinearGradient(0, y, 0, end), colors);
}
function glow(x, y, radius, color) {
  const g = gradient(c.createRadialGradient(x, y, 0, x, y, radius), [color, color.slice(0, 7) + '00']);
  oval(x, y, radius, radius, g);
}

// Sun shafts, ripples on the underside of the surface and suspended plankton.
function water(t, distance) {
  const sun = 775 + 40 * sin(t * 0.5);
  c.fillStyle = gradient(c.createRadialGradient(sun, -150, 0, sun, -150, 1040),
    ['#edfff0', '#36dacc', '#027d9e', '#10386f', '#130f3d']);
  c.fillRect(0, 0, 1280, 720);
  glow(sun, -95, 408, '#ecffe2bf');
  for (let i = 0; i < 26; i++) {
    const x = 160 + seed(i) * 1100;
    const w = 6 + seed(i + 70) ** 3 * 110;
    const drift = (x - sun) * 0.85 - 310 + sin(t * 0.6 + i) * 28;
    c.save();
    c.transform(1, 0, drift / 720, 1, x, 0);
    path('M0 0 H' + w + ' L' + w * 2 + ' 720 H0Z', vertical(0, 610, '#dbffea22', '#dbffea00'));
    c.restore();
  }
  for (let i = 0; i < 115; i++) {
    const x = wrap(1490 * seed(i) - distance * 0.055 + 15 * sin(t + i), 1490) - 105;
    const y = 72 * seed(i + 76) ** 2 + 3 * sin(i + t * 1.3);
    oval(x, y, 9 + seed(i + 31) * 89, 1 + seed(i + 53) * 4, '#c8fff338', 0.04 * sin(i + t));
  }
  for (let i = 0; i < 165; i++) {
    const size = 0.5 + 2 * seed(i) ** 3;
    const x = wrap(1280 * seed(i + 1) - distance * size * 0.25, 1280);
    const y = wrap(720 * seed(i + 2) - t * size * 9, 720);
    oval(x, y, size, size, '#c9fff37a');
    if (size > 2) glow(x, y, 11 + 5 * sin(i + t * 2), '#a5ffef4d');
  }
}

function school(t, x, y, size, count) {
  c.save();
  c.translate(x, y);
  c.scale(size, size);
  for (let i = 1; i <= count; i++) {
    c.save();
    c.translate(seed(i) * 320 + sin(i + t) * 14, seed(i + 7) * 86 + 9 * sin(t * 2 + i));
    c.rotate(0.12 * cos(t * 2 + i) - 0.12);
    const s = 0.4 + seed(i + 6) * 0.8;
    c.scale(s, s);
    path('M-14 0 Q-3 -10 11 -1 L20 -6 Q16 0 20 6 L11 1 Q-3 10 -14 0', '#06466ca6');
    path('M-9 0 Q-2 4 7 2 Q-3 7 -9 0', '#a7ffef9e');
    c.restore();
  }
  c.restore();
}

// Repeating outcrops at three distances. Each plant bends from its root.
function kelp(t, x, y, h, color) {
  c.save();
  c.translate(x, y);
  c.scale(h / 100, h / 100);
  c.transform(1, 0, 0.22 * sin(t + x), 1, 0, 0);
  path('M0 0 C-20 -40 12 -54 -4 -100 C22 -74 -6 -33 0 0', color);
  path('M0 0 C-6 -33 -42 -46 -28 -76 C-28 -51 5 -51 0 0 M0 0 Q6 -43 30 -50 Q14 -33 0 0', color);
  c.restore();
}
function coral(n) {
  c.save();
  c.scale(0.62 + seed(n) * 0.56, 0.65 + seed(n + 1) * 0.6);
  c.rotate((seed(n + 11) - 0.5) * 0.65);
  const pink = n % 2 === 0;
  const tip = pink ? '#ff997b' : '#80ffdc';
  const shade = pink ? '#ce3159' : '#14aaa4';
  const branch = 'M0 16 Q18 -32 -3 -108 M7 -14 Q41 -16 45 -68 M3 -36 Q-38 -49 -31 -82 M2 -67 Q24 -76 24 -94 M-28 -59 Q-59 -55 -62 -82 M40 -41 Q67 -47 63 -71';
  path(branch, null, vertical(-97, 17, tip, shade, '#1b2451'), 12);
  for (const [x, y] of [[-3,-108], [45,-68], [-31,-82], [24,-94], [-62,-82], [63,-71]]) {
    oval(x, y, 6, 6, tip);
    oval(x - 1, y - 2, 3, 2, '#fff6bc');
  }
  c.restore();
  for (let j = 0; j < 6; j++) {
    c.save();
    c.translate(j * 15 - 19, 24);
    c.rotate((j - 2) * 0.19);
    const h = 19 + 41 * seed(n * 5 + j);
    box(-9, -h, 18, h + 5, 9, vertical(-h, 17, shade, '#101e46'));
    oval(0, -h + 5, 8, 5, tip);
    oval(0, -h + 5, 6, 3, '#281445');
    c.restore();
  }
}
function reef(t, distance, layer) {
  const colors = ['#094e7861', '#0b335ea8', '#071a39'];
  const rock = colors[layer];
  const pitch = [365, 470, 390][layer];
  const offset = distance * [0.15, 0.44, 1][layer];
  const start = Math.floor(offset / pitch);
  for (let i = start - 2; i <= start + 5; i++) {
    const n = i + 14 * layer;
    const x = i * pitch - offset + 74 * sin(n * 4) + (layer === 2 ? 86 : 0);
    if (x < -350 || x > 1620) continue;
    const h = [200, 162, 104][layer] * (0.4 + seed(n) + 0.45 * cos(i * 2));
    const y = 720 - h;
    c.save();
    c.translate(x, y);
    for (let j = 0; j < 4; j++) {
      kelp(t, j * 45 - 75, 29, 37 + 128 * seed(n * 4 + j), layer === 2 ? '#074363' : rock);
    }
    path('M-340 410 L-320 206 -176 146 -140 64 -72 4 4 -8 82 12 111 90 186 122 231 218 350 244 V490 H-340Z', rock);
    path('M-176 146 L-140 64 -72 4 4 -8 82 12 -6 8 -108 62 -122 125Z', '#38cece24');
    if (layer === 2) {
      coral(n);
      path('M-146 73 Q-135 20 -66 32 Q-33 -17 10 15 Q67 -1 89 44 L121 98 V185 H-150Z', '#061735');
      kelp(t, 70, 74, 96 + 110 * seed(n), '#071634');
      kelp(t, -66, 67, 87 + 90 * seed(n + 1), '#091839');
      for (let j = 0; j < 10; j++) {
        const dx = 116 * seed(n + j) - 55;
        const dy = 28 + 48 * seed(n + j + 6);
        oval(dx, dy, 1 + seed(j) * 4, 2 + seed(j) * 3, '#20446a');
      }
    }
    c.restore();
  }
}

// The bell contracts before each upward stroke. Waves travel down the arms.
function lantern(t, x, y, size, pulse) {
  const beat = t * 3.1 + size * 13;
  const lift = sin(beat);
  c.save();
  c.translate(x + 12 * sin(beat * 0.5), y + lift * 10 * size);
  c.rotate(0.22 + 0.12 * sin(beat * 0.5));
  c.scale(size, size);
  glow(0, 0, 160, '#ff659649');
  if (pulse) {
    c.save();
    c.globalAlpha *= pulse;
    glow(0, 0, 210, '#fffca6ad');
    for (let i = 0; i < 24; i++) {
      const a = i * 2.4;
      const r = 84 + 68 * seed(i) + (1 - pulse) * 70;
      oval(r * cos(a), r * sin(a), 2, 2, '#fffecb');
    }
    c.restore();
  }
  for (let i = -4; i <= 4; i++) {
    const length = 125 + 113 * seed(i + 13);
    c.beginPath();
    for (let j = 0; j <= 32; j++) {
      const f = j / 32;
      const u = i * 12 + f * (i * 6 + 21 * sin(beat - f * 8 + i) + 10 * sin(beat - f * 15));
      c.lineTo(u, f * length);
    }
    c.lineWidth = i % 2 ? 2 : 7;
    c.strokeStyle = vertical(0, length, '#fff2cb', i % 2 ? '#ffd7cd' : '#ff779ec2', '#ffa7db24');
    c.stroke();
  }
  c.scale(1 + lift * 0.09, 1 - lift * 0.1);
  oval(0, 3, 85, 22, '#923466a3');
  const dome = 'M-85 2 C-85 -96 76 -119 86 1 Q79 16 61 10 Q43 27 24 15 Q0 32 -22 15 Q-39 27 -58 10 Q-80 17 -85 2Z';
  path(dome, vertical(-79, 23, '#fff8c8', '#ffaa89', '#fb457abf', '#ffada7ea'), '#fff5d1', 2);
  path('M-62 9 Q-68 -44 -14 -72 M-22 15 Q-32 -30 -2 -74 M24 15 Q36 -43 7 -74 M61 10 Q70 -29 21 -69', null, '#fff3c77a', 2);
  path('M-66 -30 Q-51 -60 -17 -63 Q-42 -54 -66 -30', '#fffbe5');
  for (let i = 0; i < 17; i++) {
    const spot = 1.3 + 2.5 * seed(i);
    oval(i * 9 - 72, 1 - 23 * seed(i + 4), spot, spot, '#fff6cd');
  }
  glow(0, -18, 79, '#ffda8b9c');
  c.globalAlpha = pulse;
  glow(0, -18, 95, '#fff9af');
  c.restore();
}

function wake(t, boost, distance) {
  for (let i = 0; i < 49; i++) {
    const age = wrap(seed(i) + t * 0.42 + distance * 0.0014, 1);
    const x = -177 - age * (245 + 73 * seed(i + 3));
    const y = 8 - age * age * (115 + 120 * seed(i + 6)) + (seed(i + 1) - 0.5) * 63 + 4 * sin(i + 4 * t);
    const r = (1 + 6 * seed(i + 2) ** 3) * (0.85 + boost * 0.55);
    c.globalAlpha = 1 - age;
    oval(x, y, r, r, '#a6ffff35');
    c.lineWidth = 1.2;
    c.strokeStyle = '#b4ffffb5';
    c.stroke();
    oval(x - r * 0.3, y - r * 0.4, r * 0.32, r * 0.21, '#eaffff', -0.5);
  }
  c.globalAlpha = 1;
}

const navy = '#081e39';
const gold = '#ffc43d';
const white = '#fff8d9';

function submarine(t, boost, distance) {
  wake(t, boost, distance);
  // Searchlight and propeller
  const beam = gradient(c.createLinearGradient(134, 42, 620, 112), ['#fff9bd93', '#fffbce22', '#fff9bd00']);
  path('M136 33 L650 -39 V333 L136 55Z', beam);
  const rotor = cos(t * 7 + distance * 0.04);
  oval(-174, 3, 11, 16 + 38 * abs(rotor), '#091f3d', 0.22 * rotor);
  oval(-177, 2, 5, 13 + 35 * abs(rotor), '#5498ae', 0.22 * rotor);
  box(-190, -8, 64, 22, 11, navy);
  box(-186, -6, 18, 13, 6, '#659cb1');
  // Fins, landing skids, snorkel and beacon
  path('M-128 -11 L-151 -69 Q-151 -80 -137 -75 L-80 -37 L-91 30 L-139 77 Q-152 83 -150 69Z', '#fa6737', navy, 6);
  path('M-146 -62 L-111 -36 L-142 -45 M-144 49 L-117 36 L-146 64', white);
  path('M-74 61 L-88 105 H83 L100 94 M56 65 L65 102', null, navy, 13);
  path('M-84 102 H82 L99 91', null, '#65889b', 4);
  box(-52, -112, 14, 56, 5, navy);
  box(-48, -108, 5, 25, 2, '#99dce0');
  box(-59, -124, 29, 29, 14, '#ff533c');
  box(-62, -104, 35, 10, 4, navy);
  glow(-45, -113, 36 + 12 * cos(t * 6), '#ff85469c');
  oval(-48, -116, 6, 5, white);
  box(-84, -90, 81, 45, 14, navy);
  box(-80, -86, 76, 38, 12, gold);
  box(-73, -83, 50, 5, 2, white);
  // Enamel pressure hull
  const hull = 'M-149 -20 Q-90 -85 -16 -81 C73 -92 139 -51 145 13 Q145 81 34 86 Q-88 92 -149 31Z';
  path(hull, vertical(-80, 89, '#fff685', '#ffd12a', '#ffa217', '#c54d23'), navy, 7);
  path('M-137 -26 Q-84 -76 -10 -78 M-147 -13 L-134 -25', null, '#fffed1', 5);
  path('M-142 30 Q-37 73 124 36 C76 103 -74 93 -142 30', '#9e352f69');
  path('M-99 -48 Q-122 3 -99 62 L-85 67 Q-111 0 -83 -58Z', '#fff5cd');
  box(-163, -24, 31, 54, 9, navy);
  box(-158, -20, 10, 44, 5, '#40718a');
  for (let i = 0; i < 3; i++) box(-90 + i * 10, -16, 6, 28, 3, navy);
  box(-86, 25, 62, 6, 3, '#d55b23');
  box(-84, 26, 58, 2, 1, '#fff6aa');
  c.font = 'bold 27px monospace';
  c.fillStyle = navy;
  c.fillText('07', -54, 8);
  path('M-86 40 Q-32 59 22 52 M-80 -34 Q-47 -49 -18 -45', null, '#93432569', 2);
  for (const [x, y] of [[-75, -41], [-51, -48], [-27, -50]]) oval(x, y, 2.5, 2.5, '#935023');

  // Bolted viewport, pilot and reflections
  c.save();
  c.translate(77, -7);
  oval(0, 0, 87, 86, navy);
  oval(0, -2, 81, 81, vertical(-83, 80, '#f5fff2', '#83aeae', '#39607b'));
  oval(0, 0, 72, 72, navy);
  for (let i = 0; i < 12; i++) {
    const a = i * PI / 6;
    oval(76 * cos(a), 76 * sin(a), 2.6, 2.6, navy);
  }
  oval(0, 0, 66, 66, vertical(-66, 66, '#63f5f1', '#107096', '#08284c'));
  path('M-40 49 Q-1 -10 42 48 Q6 81 -40 49', '#ff8540');
  path('M-16 29 V55 M9 29 V55', null, '#90343c', 7);
  box(-10, 40, 14, 8, 2, white);
  box(-48, -27, 83, 60, 24, '#9dc9cd');
  box(-46, -31, 83, 57, 24, white);
  box(-27, -23, 65, 42, 18, navy);
  const blink = wrap(t + 1.1, 3.3) < 0.13;
  for (const x of [-5, 23]) oval(x + boost * 3, -3, 5, blink ? 1 : 10, '#7affeb');
  oval(-42, 1, 14, 17, navy);
  oval(-42, 1, 10, 12, '#ff833b');
  path('M-55 -29 Q-32 -70 12 -60 Q-26 -56 -43 -24 Q-57 -16 -55 -29', '#effffdd9');
  path('M45 -38 Q70 -7 49 26 Q58 -11 45 -38', '#cbfffc94');
  c.restore();
  box(113, 24, 37, 39, 11, navy);
  oval(145, 43, 10, 16, '#fffad4');
  glow(148, 43, 66, '#fff492ac');
  oval(147, 43, 7, 13, '#ffffed');
}

function instruments(speed, pressed, age) {
  const ink = '#ddfff6';
  c.fillStyle = vertical(560, 720, '#05132e00', '#03122aee');
  c.fillRect(0, 560, 1280, 160);
  c.fillStyle = vertical(0, 120, '#052044a6', '#05204400');
  c.fillRect(0, 0, 1280, 120);
  path('M39 49 C46 31 62 65 73 43 M39 60 C46 42 62 76 73 54', null, ink, 4);
  c.font = 'bold 26px sans-serif';
  c.fillStyle = ink;
  c.fillText('agentsurf', 86, 61);
  c.font = 'bold 21px monospace';
  c.fillText(speed.toFixed(1) + ' kn', 1155, 60);
  for (let i = 0; i < 7; i++) {
    const h = 8 + i * 3;
    box(1085 + i * 9, 61 - h, 5, h, 2, i < speed ? '#86ffdf' : '#dfffff5c');
  }
  for (const [label, x, w, on] of [['Boost', 40, 52, pressed], ['Sonar', 200, 92, age < 0.65]]) {
    box(x, 641, w, 41, 9, on ? gold : '#dfffff94');
    if (!on) box(x + 2, 643, w - 4, 37, 7, '#0b2340');
    const color = on ? navy : white;
    if (label === 'Boost') {
      path('M55 661 H77 M68 652 L77 661 68 670', null, color, 3);
    } else {
      c.font = 'bold 21px monospace';
      c.fillStyle = color;
      c.textAlign = 'center';
      c.fillText('SPACE', x + w / 2, 669);
      c.textAlign = 'left';
    }
    c.font = 'bold 22px sans-serif';
    c.fillStyle = ink;
    c.fillText(label, x + w + 14, 669);
  }
}

let start, pressed = false, ping = false;
let changed = 0, throttle = 0, travel = 0, target = 0;
let sonar = -10, originX = 0, originY = 0;
function key(e) {
  const name = e.code || e.key;
  if (name === 'ArrowRight') pressed = e.type === 'keydown';
  else if (name === 'Space' || name === ' ') {
    if (e.type === 'keydown' && !e.repeat) ping = true;
  } else return;
  e.preventDefault();
}
addEventListener('keydown', key);
addEventListener('keyup', key);
addEventListener('blur', () => { pressed = false; });

function frame(ms) {
  start ??= ms;
  const t = (ms - start) / 1000;

  // Solve the throttle response from the last key change so skipped frames
  // don't change the distance travelled or the phase of the propeller.
  const dt = t - changed;
  const boost = throttle + (target - throttle) * (1 - exp(-4 * dt));
  const distance = travel + 46 * t + 211 * (target * dt + (throttle - boost) / 4);
  if (target !== Number(pressed)) {
    travel = distance - 46 * t;
    changed = t;
    throttle = boost;
    target = Number(pressed);
  }
  const x = 432 + boost * 93 + sin(t * 1.5) * 9;
  const y = 363 + sin(t * 2) * 15 - boost * 15;
  const pitch = 0.045 * cos(t * 2) - boost * 0.08;
  if (ping) {
    sonar = t;
    originX = x + 145 * cos(pitch) - 43 * sin(pitch);
    originY = y + 145 * sin(pitch) + 43 * cos(pitch);
    ping = false;
  }
  const age = t - sonar;
  const w = Math.round(canvas.clientWidth * devicePixelRatio);
  if (w !== canvas.width) {
    canvas.width = w;
    canvas.height = Math.round(w * 9 / 16);
  }
  c.setTransform(w / 1280, 0, 0, canvas.height / 720, 0, 0);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  water(t, distance);
  reef(t, distance, 0);
  school(t, wrap(750 - distance * 0.25 - t * 31, 1800) - 320, 122, 0.73, 18);
  school(t, wrap(1430 - distance * 0.35 - t * 32, 1800) - 320, 346, 0.53, 13);
  reef(t, distance, 1);
  for (const [cx, cy, size] of [[730, 150, 0.38], [1184, 222, 0.55], [1355, 431, 0.72], [969, 313, 1]]) {
    const jx = wrap(cx + 180 - distance * (0.23 - size * 0.08), 1720) - 180;
    const jy = wrap(cy + 310 - t * 14 * size, 1120) - 310;
    const since = age - Math.hypot(originX - jx, originY - jy) / 585;
    lantern(t, jx, jy, size, Math.max(0, Math.min(1 + since * 9, 1 - since * 1.3)));
  }
  if (age < 1.6) {
    for (const lag of [0, 0.14, 0.28]) {
      const r = (age - lag) * 585;
      if (r < 1) continue;
      c.globalAlpha = (1 - age / 1.6) * (1 - lag * 2);
      c.beginPath();
      c.arc(originX, originY, r, 0, PI * 2);
      c.lineWidth = 4;
      c.strokeStyle = '#bcffec';
      c.stroke();
      c.lineWidth = 20;
      c.strokeStyle = '#60ffdb38';
      c.stroke();
    }
    c.globalAlpha = 1;
  }
  c.save();
  c.translate(x, y);
  c.rotate(pitch);
  submarine(t, boost, distance);
  c.restore();
  reef(t, distance, 2);
  instruments(1.3 + boost * 5.7, pressed, age);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
</script>
</html>
`;
