// Demo content only: a small self-contained canvas voxel renderer the mock model
// "writes" so the dashboard has something real to preview in demo mode.

const WORLD = {
  'medieval-castle': { title: 'Medieval Castle', seed: 11, hill: 4, water: 1, sky: ['#6fa8ff', '#e6f0ff'], ground: '#7a5a3a', top: '#5fa040', waterC: '#2f6fd0', stone: '#a3a6ad', roof: '#b03a2e', wall: '#d8cfbf', wood: '#6b4626', leaf: '#3f8f3a', accent: '#f2c744', glow: '#ffd27a',
    features: [['castle', 12, 12], ['trees', 16], ['houses', 3]],
    extra: "// banners on every tower + torches along the wall walk\nfor (const [x, z] of [[6, 6], [18, 6], [6, 18], [18, 18]]) { const y = gy(x, z) + 11; put(x, y, z, W.accent); put(x, y + 1, z, W.accent); }\nfor (let k = 7; k < 18; k += 3) { put(k, gy(k, 6) + 5, 6, W.glow, 'g'); put(k, gy(k, 18) + 5, 18, W.glow, 'g'); }" },
  'mediterranean-harbor': { title: 'Mediterranean Harbor', seed: 23, hill: 9, water: 2, sky: ['#4aa3ff', '#fff3df'], ground: '#c9a27a', top: '#d8c49a', waterC: '#1f86d6', stone: '#e9e4da', roof: '#2f6fd6', wall: '#f6f2ea', wood: '#8a5a32', leaf: '#5d9b45', accent: '#e46b3c', glow: '#ffe9a8',
    features: [['houses', 16], ['lighthouse', 3, 20], ['trees', 6], ['boats', 4]],
    extra: "// bougainvillea + terracotta pots on the terraces\nfor (let k = 0; k < 40; k++) { const x = 3 + (R() * 18) | 0, z = 3 + (R() * 18) | 0; if (H[x][z] > W.water + 1) put(x, gy(x, z), z, R() < .5 ? '#d9408f' : W.accent); }" },
  'floating-sky-island': { title: 'Floating Sky Island', seed: 37, hill: 4, water: -9, floating: true, sky: ['#7cc6ff', '#fff0f6'], ground: '#8a6a4a', top: '#62c25a', waterC: '#7fd3ff', stone: '#6f6a78', roof: '#6b5bd6', wall: '#efe6d6', wood: '#7a5130', leaf: '#4db06a', accent: '#b98cff', glow: '#c6a6ff',
    features: [['crystals', 18], ['waterfall', 20, 12], ['trees', 10], ['houses', 2]],
    extra: "// dangling roots and a second waterfall off the east cliff\nfor (let k = 0; k < 26; k++) { const x = 4 + (R() * 16) | 0, z = 4 + (R() * 16) | 0; let y = bottom(x, z); for (let d = 1; d < 3 + R() * 4; d++) put(x, y - d, z, W.wood); }\nB.waterfall(4, 12);" },
  'pirate-cove': { title: 'Pirate Cove', seed: 41, hill: 6, water: 2, sky: ['#3fb6ff', '#fff4d6'], ground: '#b48a58', top: '#e9d39a', waterC: '#14a7c8', stone: '#7b7570', roof: '#6b3d1f', wall: '#8a5a32', wood: '#5a361b', leaf: '#3fa34d', accent: '#e23b3b', glow: '#ffc861',
    features: [['palms', 9], ['ship', 4, 19], ['cave', 17, 8]],
    extra: "// treasure chest in the cave + a jolly roger\nput(17, gy(17, 8), 9, '#c8902c'); put(17, gy(17, 8) + 1, 9, W.glow, 'g');\nput(8, 13, 19, '#111'); put(8, 13, 20, '#111'); put(8, 12, 19, '#eee');" },
  'jungle-temple': { title: 'Jungle Temple', seed: 53, hill: 3, water: 1, sky: ['#86c9a0', '#f2f6d8'], ground: '#5b4630', top: '#3c8f3a', waterC: '#2f9a8a', stone: '#9b9673', roof: '#7d7a5c', wall: '#b3ad86', wood: '#5b3a1e', leaf: '#2f8a34', accent: '#d9b44a', glow: '#9cff8a',
    features: [['pyramid', 12, 12, 7], ['trees', 26], ['vines', 60]],
    extra: "// glowing glyphs on the temple stairs + fireflies\nfor (let k = 1; k < 7; k += 2) put(12, gy(12, 12) + k - 1, 12 + 8 - k, W.glow, 'g');\nfor (let k = 0; k < 18; k++) put((R() * 24) | 0, 5 + (R() * 8) | 0, (R() * 24) | 0, W.glow, 'g');" },
  'treehouse-village': { title: 'Treehouse Village', seed: 67, hill: 3, water: 0, sky: ['#ffb36b', '#ffe9c9'], ground: '#5a4128', top: '#4f8f3c', waterC: '#3d8fb0', stone: '#7a7468', roof: '#a8552e', wall: '#c99b62', wood: '#6a4423', leaf: '#3e8f4a', accent: '#f0a03a', glow: '#8ff0ff',
    features: [['bigtrees', 4], ['glowflora', 40], ['trees', 6]],
    extra: "// lanterns hanging along every rope bridge\nfor (const [x, y, z] of BRIDGE) if ((x + z) % 3 === 0) put(x, y - 1, z, W.accent, 'g');" },
  'cyberpunk-alley': { title: 'Cyberpunk Alley', seed: 79, hill: 0, water: 0, flat: true, night: true, sky: ['#090018', '#3a0b4a'], ground: '#1b1d26', top: '#22252f', waterC: '#2a3550', stone: '#2b2e3a', roof: '#3a3f52', wall: '#2f3242', wood: '#444', leaf: '#333', accent: '#ff2bd6', glow: '#00f0ff',
    features: [['city', 0]],
    extra: "// rain puddles + hovering drone lights\nfor (let k = 0; k < 30; k++) put(10 + (R() * 4) | 0, 1, (R() * 24) | 0, '#4d6fff', 'w');\nfor (let k = 0; k < 6; k++) put(6 + k * 2, 14 + (k % 3), 4 + k * 3, k % 2 ? W.accent : W.glow, 'g');" },
  'alpine-village': { title: 'Alpine Village', seed: 97, hill: 8, water: 1, snow: true, night: true, dusk: true, sky: ['#2b2d6e', '#f29a76'], ground: '#6f6a66', top: '#eef3fa', waterC: '#bfe4ff', stone: '#8b8f98', roof: '#f4f8ff', wall: '#8a5a32', wood: '#5a3a1f', leaf: '#2f5f3c', accent: '#c73a2b', glow: '#ffbf5a',
    features: [['river'], ['bridge'], ['chalets', 7], ['pines', 22]],
    extra: "// chimney smoke + the tiny red train on the bridge\nfor (const [x, y, z] of CHIMNEYS) for (let k = 1; k < 4; k++) put(x, y + k, z, '#c9ccd6');\nfor (let k = 0; k < 4; k++) put(9 + k, BRIDGE_Y + 1, 12, k ? W.accent : '#222');" },
};

const ENGINE = String.raw`
let s = W.seed; const R = () => (s = s * 16807 % 2147483647) / 2147483647;
const V = new Map(), K = (x, y, z) => x + '|' + y + '|' + z;
const put = (x, y, z, c, e) => V.set(K(x, y, z), { x, y, z, c, e });
const N = 24, H = [], BRIDGE = [], CHIMNEYS = []; let BRIDGE_Y = 0;
const gy = (x, z) => { x = Math.max(0, Math.min(N - 1, x | 0)); z = Math.max(0, Math.min(N - 1, z | 0)); return Math.max(H[x][z], W.water + 1); };
const bottom = (x, z) => { for (let y = -30; y < 30; y++) if (V.has(K(x, y, z))) return y; return 0; };
function box(x0, y0, z0, x1, y1, z1, c, e) { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) put(x, y, z, c, e); }
function shell(x0, y0, z0, x1, y1, z1, c) { for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) if (x == x0 || x == x1 || z == z0 || z == z1) put(x, y, z, c); }
function roof(x0, z0, x1, z1, y, c) { for (let k = 0; x0 + k <= x1 - k && z0 + k <= z1 - k; k++) box(x0 + k, y + k, z0 + k, x1 - k, y + k, z1 - k, c); }

function terrain() {
  for (let x = 0; x < N; x++) { H[x] = []; for (let z = 0; z < N; z++) {
    const d = Math.hypot(x - N / 2 + .5, z - N / 2 + .5) / (N / 2);
    let h = Math.round(W.hill * (1 - d * d) + Math.sin(x * .6 + W.seed) * 1.1 + Math.cos(z * .45) * 1.1);
    if (W.flat) { H[x][z] = 1; continue; }
    if (W.floating) {
      if (d > .92) { H[x][z] = -99; continue; }
      h = Math.max(2, h) + 6; const depth = Math.round((1 - d) * 10 + R() * 2);
      for (let y = h - depth; y < h; y++) put(x, y, z, y < h - 1 ? (y < h - 3 ? W.stone : W.ground) : W.top);
      H[x][z] = h; continue;
    }
    h = Math.max(1, h); H[x][z] = h;
    for (let y = 0; y < h; y++) put(x, y, z, y === h - 1 ? W.top : W.ground);
    for (let y = h; y <= W.water; y++) put(x, y, z, W.waterC, 'w');
  } }
}
const land = (x, z) => H[x] && H[x][z] > W.water + 1;
function spot(m = 2) { for (let t = 0; t < 60; t++) { const x = m + (R() * (N - 2 * m)) | 0, z = m + (R() * (N - 2 * m)) | 0; if (land(x, z) && !V.has(K(x, gy(x, z), z))) return [x, z]; } return null; }

function tree(x, z) { const y = gy(x, z); box(x, y, z, x, y + 2, z, W.wood); for (let a = -2; a <= 2; a++) for (let b = -1; b <= 2; b++) for (let c = -2; c <= 2; c++) if (a * a + b * b + c * c < 6 && R() > .15) put(x + a, y + 4 + b, z + c, W.leaf); }
function pine(x, z) { const y = gy(x, z); put(x, y, z, W.wood); for (let k = 0; k < 6; k++) { const r = k < 2 ? 2 : k < 4 ? 1 : 0; box(x - r, y + 1 + k, z - r, x + r, y + 1 + k, z + r, k % 2 && W.snow ? '#f4f8ff' : W.leaf); } }
function palm(x, z) { const y = gy(x, z); for (let k = 0; k < 6; k++) put(x + (k > 3 ? 1 : 0), y + k, z, W.wood); for (const [a, b] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1]]) for (let k = 1; k < 4; k++) put(x + 1 + a * k, y + 6 - (k > 2 ? 1 : 0), z + b * k, W.leaf); }
function house(x, z, w = 3, d = 3, h = 3) { const y = gy(x, z); shell(x, y, z, x + w - 1, y + h - 1, z + d - 1, W.wall); for (let k = 0; k < w; k += 2) put(x + k, y + 1, z, W.glow, 'g'); roof(x - 1, z - 1, x + w, z + d, y + h, W.roof); CHIMNEYS.push([x + w - 1, y + h + 1, z + d - 1]); put(x + w - 1, y + h + 1, z + d - 1, W.stone); }
function tower(x, z, h, c, rc) { const y = gy(x, z); shell(x - 1, y, z - 1, x + 1, y + h - 1, z + 1, c); if (rc) { box(x - 1, y + h, z - 1, x + 1, y + h, z + 1, rc); put(x, y + h + 1, z, rc); put(x, y + h + 2, z, rc); } }

const B = {
  trees(n) { for (let k = 0; k < n; k++) { const p = spot(); if (p) tree(...p); } },
  pines(n) { for (let k = 0; k < n; k++) { const p = spot(1); if (p) pine(...p); } },
  palms(n) { for (let k = 0; k < n; k++) { const p = spot(); if (p) palm(...p); } },
  houses(n) { for (let k = 0; k < n; k++) { const p = spot(3); if (p) house(p[0], p[1], 3 + (R() * 2 | 0), 3, 2 + (R() * 3 | 0)); } },
  chalets(n) { for (let k = 0; k < n; k++) { const p = spot(3); if (p && Math.abs(p[1] - 12) > 2) house(p[0], p[1], 4, 3, 3); } },
  castle(cx, cz) {
    for (let a = 0; a < 6.3; a += .05) { const x = Math.round(cx + Math.cos(a) * 9), z = Math.round(cz + Math.sin(a) * 9); if (H[x] && H[x][z] !== undefined) { V.delete(K(x, H[x][z] - 1, z)); put(x, H[x][z] - 1, z, W.waterC, 'w'); } }
    const y = gy(cx, cz); box(cx - 7, 0, cz - 7, cx + 7, y - 1, cz + 7, W.top);
    shell(cx - 6, y, cz - 6, cx + 6, y + 3, cz + 6, W.stone);
    for (let k = -6; k <= 6; k += 2) { put(cx + k, y + 4, cz - 6, W.stone); put(cx + k, y + 4, cz + 6, W.stone); put(cx - 6, y + 4, cz + k, W.stone); put(cx + 6, y + 4, cz + k, W.stone); }
    for (const [a, b] of [[-6, -6], [6, -6], [-6, 6], [6, 6]]) tower(cx + a, cz + b, 8, W.stone, W.roof);
    tower(cx, cz, 11, W.wall, W.roof); put(cx, y + 14, cz, W.accent); put(cx, y + 15, cz, W.accent);
    box(cx - 1, y, cz + 6, cx + 1, y + 1, cz + 6, W.wood); box(cx - 1, y, cz + 7, cx + 1, y, cz + 9, W.wood);
  },
  lighthouse(x, z) { const y = gy(x, z); for (let k = 0; k < 12; k++) shell(x - 1, y + k, z - 1, x + 1, y + k, z + 1, (k >> 1) % 2 ? W.accent : W.wall); box(x - 1, y + 12, z - 1, x + 1, y + 12, z + 1, W.glow, 'g'); put(x, y + 13, z, W.roof); },
  boats(n) { for (let k = 0; k < n; k++) { const x = 1 + (R() * 22) | 0, z = 1 + (R() * 22) | 0; if (!land(x, z)) { box(x, W.water + 1, z, x + 2, W.water + 1, z, k % 2 ? W.accent : W.roof); put(x + 1, W.water + 2, z, W.wall); } } },
  ship(cx, cz) { const y = W.water + 1; box(cx - 4, y, cz - 1, cx + 4, y, cz + 1, W.wood); box(cx - 3, y - 1, cz, cx + 3, y - 1, cz, W.wood); box(cx - 4, y + 1, cz - 1, cx + 4, y + 1, cz + 1, W.wall); for (const m of [-2, 2]) { box(cx + m, y + 2, cz, cx + m, y + 9, cz, W.wood); box(cx + m, y + 4, cz - 2, cx + m, y + 8, cz + 2, '#f4efe2'); } put(cx + 2, y + 10, cz, W.accent); },
  cave(x, z) { const y = gy(x, z); box(x - 2, y, z - 2, x + 2, y + 4, z + 2, W.stone); box(x - 1, y, z, x + 1, y + 2, z + 3, W.stone); for (let a = -1; a <= 1; a++) for (let b = 0; b <= 2; b++) V.delete(K(x + a, y + b, z + 2)); },
  pyramid(cx, cz, lv) { const y = gy(cx, cz); for (let k = 0; k <= lv; k++) box(cx - lv + k, y + k - 1, cz - lv + k, cx + lv - k, y + k - 1, cz + lv - k, k % 2 ? W.stone : W.wall); for (let k = 0; k < lv; k++) box(cx - 1, y + k - 1, cz + lv - k, cx + 1, y + k - 1, cz + lv - k, W.accent); shell(cx - 1, y + lv, cz - 1, cx + 1, y + lv + 2, cz + 1, W.stone); roof(cx - 1, cz - 1, cx + 1, cz + 1, y + lv + 3, W.roof); },
  vines(n) { const vs = [...V.values()].filter(v => v.c === W.stone || v.c === W.wall); for (let k = 0; k < n && vs.length; k++) { const v = vs[R() * vs.length | 0]; put(v.x, v.y, v.z, W.leaf); } },
  crystals(n) { for (let k = 0; k < n; k++) { const x = 4 + (R() * 16) | 0, z = 4 + (R() * 16) | 0, y = bottom(x, z); const L = 2 + (R() * 4 | 0); for (let d = 1; d <= L; d++) put(x, y - d, z, d === L ? W.glow : W.accent, 'g'); } },
  waterfall(x, z) { let y = gy(x, z); for (let d = 0; d < 22; d++) put(x, y - d, z, W.waterC, 'w'); },
  bigtrees(n) {
    const P = [[6, 6], [17, 7], [7, 17], [17, 17]].slice(0, n);
    for (const [x, z] of P) { const y = gy(x, z); box(x, y, z, x + 1, y + 10, z + 1, W.wood); for (let a = -4; a <= 5; a++) for (let b = -2; b <= 3; b++) for (let c = -4; c <= 5; c++) if ((a - .5) ** 2 + b * b * 2 + (c - .5) ** 2 < 22 && R() > .25) put(x + a, y + 12 + b, z + c, W.leaf);
      box(x - 2, y + 7, z - 2, x + 3, y + 7, z + 3, W.wood); shell(x - 1, y + 8, z - 1, x + 2, y + 9, z + 2, W.wall); put(x - 1, y + 8, z + 1, W.glow, 'g'); }
    for (let k = 0; k < P.length; k++) { const [a, b] = P[k], [c, d] = P[(k + 1) % P.length]; const ya = gy(a, b) + 7, yc = gy(c, d) + 7; for (let t = 0; t <= 1; t += .05) { const x = Math.round(a + (c - a) * t), z = Math.round(b + (d - b) * t), y = Math.round(ya + (yc - ya) * t - Math.sin(t * Math.PI) * 2); put(x, y, z, W.wood); BRIDGE.push([x, y, z]); } }
  },
  glowflora(n) { for (let k = 0; k < n; k++) { const p = spot(1); if (p) put(p[0], gy(...p), p[1], k % 2 ? W.glow : '#ff7ad9', 'g'); } },
  city() {
    for (let x = 0; x < N; x++) for (let z = 0; z < N; z++) put(x, 0, z, (x === 11 || x === 12) ? '#151722' : W.top, (x === 11 || x === 12) && R() < .3 ? 'w' : undefined);
    for (const side of [0, 14]) for (let z = 0; z < N; z += 4) { const h = 6 + (R() * 14 | 0), w = 9; box(side, 1, z, side + w, h, z + 3, R() < .5 ? W.wall : W.stone);
      for (let y = 2; y < h; y += 2) for (let k = z; k < z + 4; k++) if (R() < .35) put(side === 0 ? side + w + 1 : side - 1, y, k, R() < .5 ? W.accent : W.glow, 'g');
      if (R() < .7) box(side === 0 ? side + w + 1 : side - 1, h - 3, z + 1, side === 0 ? side + w + 1 : side - 1, h - 1, z + 1, ['#ff2bd6', '#00f0ff', '#ffe600', '#7cff4f'][R() * 4 | 0], 'g'); }
    for (let z = 0; z < N; z += 3) put(11, 6 + (z % 4), z, '#7a7f96');
  },
  river() { for (let x = 0; x < N; x++) for (let dz = -1; dz <= 1; dz++) { const z = 12 + dz; const y = Math.max(1, H[x][z] - 2); for (let yy = y; yy < H[x][z]; yy++) V.delete(K(x, yy, z)); H[x][z] = y; put(x, y - 1, z, W.waterC, 'w'); } },
  bridge() { const y = gy(11, 10) + 2; BRIDGE_Y = y; for (let x = 4; x <= 19; x++) { put(x, y, 11, W.stone); put(x, y, 12, W.stone); put(x, y, 13, W.stone); } for (const px of [7, 11, 15]) box(px, 0, 12, px, y - 1, 12, W.stone); },
};

terrain();
for (const [f, ...a] of W.features) B[f](...a);
// @more

const cv = document.getElementById('c'), g = cv.getContext('2d');
function size() { const d = Math.min(devicePixelRatio || 1, 1.5); cv.width = innerWidth * d; cv.height = innerHeight * d; }
addEventListener('resize', size); size();
const has = (x, y, z) => V.has(K(x, y, z));
const VS = [...V.values()].map(v => ({ ...v, m: [!has(v.x, v.y + 1, v.z), !has(v.x + 1, v.y, v.z), !has(v.x - 1, v.y, v.z), !has(v.x, v.y, v.z + 1), !has(v.x, v.y, v.z - 1)] })).filter(v => v.m.some(Boolean));
const FACES = [[2, 3, 7, 6], [1, 3, 7, 5], [0, 2, 6, 4], [4, 5, 7, 6], [0, 1, 3, 2]], SH = [1, .8, .8, .64, .64];
const rgb = h => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const stars = Array.from({ length: 90 }, () => [Math.random(), Math.random() * .6, Math.random()]);
let last = 0;
function frame(t) {
  requestAnimationFrame(frame); if (t - last < 30) return; last = t;
  const a = t * .00013 + .7, ca = Math.cos(a), sa = Math.sin(a), Wd = cv.width, Hd = cv.height;
  const S = Math.min(Wd / (N * 1.55), Hd / (N * 1.25)), cx = Wd / 2, cy = Hd * (W.floating ? .5 : .58) + (W.floating ? Math.sin(t * .001) * S * .4 : 0);
  const sky = g.createLinearGradient(0, 0, 0, Hd); sky.addColorStop(0, W.sky[0]); sky.addColorStop(1, W.sky[1]); g.fillStyle = sky; g.fillRect(0, 0, Wd, Hd);
  if (W.night) { g.fillStyle = '#fff'; for (const [x, y, p] of stars) { g.globalAlpha = .4 + .6 * Math.abs(Math.sin(t * .001 + p * 9)); g.fillRect(x * Wd, y * Hd, 2, 2); } g.globalAlpha = 1; }
  const P = (x, y, z) => { x -= N / 2; z -= N / 2; return [cx + (x * ca - z * sa) * S, cy + ((x * sa + z * ca) * .55 - y * .85) * S]; };
  const vis = [true, sa > 0, sa < 0, ca > 0, ca < 0];
  for (const v of VS) { const x = v.x + .5 - N / 2, z = v.z + .5 - N / 2; v.d = (x * sa + z * ca) * .85 + v.y * .55; }
  VS.sort((p, q) => p.d - q.d);
  const dark = W.night ? .55 : 1;
  for (const v of VS) {
    let [r, gg, b] = rgb(v.c), k = v.e === 'g' ? 1 + .25 * Math.sin(t * .004 + v.x + v.z) : dark;
    if (v.e === 'w') k = .85 + .15 * Math.sin(t * .003 + v.x * .7 + v.z * .5);
    const C = []; for (let i = 0; i < 8; i++) C.push(P(v.x + (i & 1), v.y + (i >> 1 & 1), v.z + (i >> 2 & 1)));
    for (let f = 0; f < 5; f++) { if (!vis[f] || !v.m[f]) continue; const q = FACES[f], sh = SH[f] * k;
      g.fillStyle = 'rgb(' + Math.min(255, r * sh | 0) + ',' + Math.min(255, gg * sh | 0) + ',' + Math.min(255, b * sh | 0) + ')';
      g.beginPath(); g.moveTo(...C[q[0]]); g.lineTo(...C[q[1]]); g.lineTo(...C[q[2]]); g.lineTo(...C[q[3]]); g.closePath(); g.fill(); }
  }
  g.fillStyle = 'rgba(255,255,255,.85)'; g.font = (14 * Math.min(devicePixelRatio || 1, 1.5)) + 'px system-ui'; g.fillText(W.title + ' · ' + VS.length + ' voxels', 16, Hd - 16);
}
requestAnimationFrame(frame);
`;

export function demoWorld(world) {
  const w = WORLD[world] || WORLD['medieval-castle'];
  const { extra, ...conf } = w;
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${w.title} — Voxel World</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:${w.sky[1]}}canvas{display:block;width:100%;height:100%}</style>
</head>
<body>
<canvas id="c"></canvas>
<script>
const W = ${JSON.stringify(conf, null, 1)};
${ENGINE}
</script>
</body>
</html>
`;
  return { html, extra };
}
