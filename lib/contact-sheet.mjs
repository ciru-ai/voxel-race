#!/usr/bin/env node
// Render a publication-ready 2560x1440 4x2 contact-sheet.png for a voxel-race run.
// Usage: node lib/contact-sheet.mjs --run <runDir> [--base http://127.0.0.1:7090] [--out <file>]
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
function loadPlaywright() {
  const home = process.env.HOME || '';
  const candidates = [
    ...(process.env.PLAYWRIGHT_MODULE ? [process.env.PLAYWRIGHT_MODULE] : []),
    'playwright',
    '/usr/lib/node_modules/playwright',
    '/usr/lib/node_modules/@playwright/cli/node_modules/playwright',
    '/usr/local/lib/node_modules/playwright',
    ...(home ? [path.join(home, '.local/share/mise/installs/playwright/latest/node_modules/playwright')] : []),
  ];
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  throw new Error('playwright not found (install with: npm i -g playwright && playwright install chromium)');
}

const args = process.argv.slice(2);
// Hard limits. A world whose page hangs the renderer becomes a "timed out" tile
// instead of stalling the whole sheet, and the process always exits, so the
// dashboard can never sit on "Rendering…" forever.
const TILE_MS = Number(process.env.SHEET_TILE_MS || 45000);
const TOTAL_MS = Number(process.env.SHEET_TOTAL_MS || 240000);
const BATCH = Math.max(1, Number(process.env.SHEET_BATCH || 2));
const t0 = Date.now();
setTimeout(() => {
  console.error(`contact sheet timed out after ${Math.round(TOTAL_MS / 1000)} s`);
  process.exit(3);
}, TOTAL_MS).unref();
const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)} s`)), ms).unref()),
]);
const log = (msg) => console.error(`[sheet +${((Date.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
const arg = (k, d = null) => { const i = args.indexOf(k); return i >= 0 && i + 1 < args.length ? args[i + 1] : d; };
const runDir = path.resolve(arg('--run', '.'));
const outFile = path.resolve(arg('--out', path.join(runDir, 'contact-sheet.png')));
// Always serve the worlds from the run folder ourselves. The dashboard's /preview route only
// knows the race it holds in memory, so after a restart or reset it 404s every world and the
// sheet comes out as blank white tiles. --base is still accepted but only used when
// SHEET_USE_BASE=1.
let baseUrl = process.env.SHEET_USE_BASE === '1' ? arg('--base', null) : null;

const cfgPath = path.join(runDir, 'race-config.json');
const resPath = path.join(runDir, 'race-results.json');
const raceCfg = fs.existsSync(cfgPath) ? JSON.parse(fs.readFileSync(cfgPath, 'utf8')) : null;
const raceRes = fs.existsSync(resPath) ? JSON.parse(fs.readFileSync(resPath, 'utf8')) : null;

const COLORS = ['#c88d22', '#3b8ef0', '#1fb5a3', '#ec6a2c', '#35b061', '#9f86f0', '#e63cbf', '#5a9fe0'];
const DEFAULT_WORLDS = [
  'medieval-castle', 'mediterranean-harbor', 'floating-sky-island', 'pirate-cove',
  'jungle-temple', 'treehouse-village', 'cyberpunk-alley', 'alpine-village',
];
const titleCase = (s) => s.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtTime = (sec) => {
  if (sec == null || !isFinite(sec)) return '—';
  const m = Math.floor(sec / 60), s = (sec % 60).toFixed(1).padStart(4, '0');
  return m ? `${m}m ${s}s` : `${Number(s).toFixed(1)}s`;
};
const fmtInt = (n) => n != null && isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
const ord = (n) => n ? n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th') : '';

const lanesMeta = (raceCfg?.lanes || DEFAULT_WORLDS.map((w) => ({ world: w, name: titleCase(w) }))).map((l, i) => {
  const r = raceRes?.lanes?.[i] || {};
  const dir = path.join(runDir, `lane-${i + 1}-${l.world}`);
  const htmlFile = path.join(dir, l.world, 'index.html');
  const size = r.fileBytes ?? (fs.existsSync(htmlFile) ? fs.statSync(htmlFile).size : null);
  return {
    i,
    lane: i + 1,
    world: l.world,
    name: l.name || titleCase(l.world),
    label: l.label || l.model || '',
    color: COLORS[i % COLORS.length],
    dir,
    htmlFile,
    exists: fs.existsSync(htmlFile),
    tokens: r.outputTokens ?? null,
    seconds: r.seconds ?? null,
    rank: r.rank ?? null,
    avgTps: r.avgDecodeTokPerSec ?? null,
    size,
  };
});

// Spin up a local ephemeral static server if --base wasn't given
let tempServer = null;
async function ensureServer() {
  if (baseUrl) return;
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
  tempServer = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const m = u.pathname.match(/^\/preview\/(\d+)(\/.*)$/);
    if (!m) { res.writeHead(404); return res.end(); }
    const lm = lanesMeta[Number(m[1]) - 1];
    if (!lm) { res.writeHead(404); return res.end(); }
    const f = path.resolve(lm.dir, '.' + decodeURIComponent(m[2]));
    if (!f.startsWith(path.resolve(lm.dir))) { res.writeHead(403); return res.end(); }
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise((resolve) => tempServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${tempServer.address().port}`;
}

async function captureTile(browser, lm) {
  if (!lm.exists) return { dataUrl: null, voxels: null, error: 'missing index.html' };
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  let voxels = null;
  let pageErr = null;
  page.on('pageerror', (e) => { if (!pageErr) pageErr = e.message; });
  try {
    await page.goto(`${baseUrl}/preview/${lm.lane}/${lm.world}/index.html`, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await page.waitForTimeout(2000);
    // Try to scrape voxel count from HUD text before hiding overlays
    voxels = await page.evaluate(() => {
      const txt = document.body?.innerText || '';
      const m = txt.match(/([0-9][0-9,\.]+)\s*(k|K)?\s*voxels?/i);
      return m ? m[1] + (m[2] || '') : null;
    });
    // Hide all non-canvas HUD overlays cleanly so the 3D scene fills the tile
    await page.evaluate(() => {
      const canvases = [...document.querySelectorAll('canvas')];
      if (!canvases.length) return;
      const keep = new Set();
      for (const c of canvases) {
        let cur = c;
        while (cur && cur !== document.documentElement) { keep.add(cur); cur = cur.parentElement; }
      }
      for (const el of document.querySelectorAll('body *')) {
        if (!keep.has(el)) el.style.setProperty('display', 'none', 'important');
      }
    });
    await page.waitForTimeout(150);
    const buf = await page.screenshot({ type: 'png', timeout: 15000 });
    return { dataUrl: `data:image/png;base64,${buf.toString('base64')}`, voxels, error: pageErr };
  } catch (e) {
    return { dataUrl: null, voxels, error: pageErr || e.message };
  } finally {
    // A renderer stuck in a scene's script can make close() hang; don't wait on it.
    await withTimeout(ctx.close(), 5000, 'closing tile').catch(() => {});
  }
}

async function captureTileBounded(browser, lm) {
  const started = Date.now();
  try {
    const r = await withTimeout(captureTile(browser, lm), TILE_MS, `${lm.world}`);
    log(`${lm.world}: ${r.dataUrl ? 'ok' : 'no image (' + r.error + ')'} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return r;
  } catch (e) {
    log(`${lm.world}: ${e.message}`);
    return { dataUrl: null, voxels: null, error: 'render timed out' };
  }
}

// Tiles rendered as each world finishes are kept in <run>/.sheet-tiles/lane-N.json,
// stamped with the world file's size and mtime, so the final sheet only renders
// worlds that are new or changed since.
const TILE_ONLY = arg('--tile', null);
const tileDir = path.join(runDir, '.sheet-tiles');
const tileCachePath = (lm) => path.join(tileDir, `lane-${lm.lane}.json`);
function worldStamp(lm) {
  try { const st = fs.statSync(lm.htmlFile); return { size: st.size, mtimeMs: st.mtimeMs }; } catch { return null; }
}
function readCachedTile(lm) {
  try {
    const c = JSON.parse(fs.readFileSync(tileCachePath(lm), 'utf8'));
    const st = worldStamp(lm);
    if (st && c.dataUrl && c.size === st.size && c.mtimeMs === st.mtimeMs) return c;
  } catch {}
  return null;
}
function writeCachedTile(lm, stamp, shot) {
  if (!shot?.dataUrl || !stamp) return;
  // Only keep the tile if the world did not change while it was being rendered.
  const now = worldStamp(lm);
  if (!now || now.size !== stamp.size || now.mtimeMs !== stamp.mtimeMs) return;
  fs.mkdirSync(tileDir, { recursive: true });
  const tmp = tileCachePath(lm) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ ...stamp, dataUrl: shot.dataUrl, voxels: shot.voxels, error: shot.error, at: Date.now() }));
  fs.renameSync(tmp, tileCachePath(lm));
}

async function main() {
  await ensureServer();
  const { chromium } = loadPlaywright();
  const shots = new Array(lanesMeta.length);
  const launchWebgl = () => chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  // --tile N: render one finished world into the tile cache and stop.
  const wanted = TILE_ONLY ? lanesMeta.filter((lm) => lm.lane === Number(TILE_ONLY)) : lanesMeta;
  const todo = [];
  for (const lm of wanted) {
    const cached = TILE_ONLY ? null : readCachedTile(lm);
    if (cached) { shots[lm.i] = cached; log(`${lm.world}: cached tile`); } else todo.push(lm);
  }
  let webglBrowser = todo.some((lm) => lm.exists) ? await launchWebgl() : null;
  try {
    // Capture a few tiles at a time to keep GPU/WebGL memory steady.
    for (let start = 0; start < todo.length; start += BATCH) {
      const batch = todo.slice(start, start + BATCH);
      const stamps = batch.map(worldStamp);
      const res = await Promise.all(batch.map((lm) => (lm.exists ? captureTileBounded(webglBrowser, lm) : captureTile(null, lm))));
      res.forEach((r, idx) => { shots[batch[idx].i] = r; writeCachedTile(batch[idx], stamps[idx], r); });
      // A world that hung keeps its renderer spinning and starves the next tiles: start a fresh browser.
      if (res.some((r) => r.error === 'render timed out') && start + BATCH < todo.length) {
        log('restarting capture browser after a hung world');
        await withTimeout(webglBrowser.close(), 10000, 'closing hung browser').catch((e) => log(e.message));
        webglBrowser = await launchWebgl();
      }
    }
  } finally {
    if (webglBrowser) await withTimeout(webglBrowser.close(), 10000, 'closing capture browser').catch((e) => log(e.message));
  }
  if (TILE_ONLY) {
    if (tempServer) tempServer.close();
    log(`tile ${TILE_ONLY} ${shots[wanted[0]?.i]?.dataUrl ? 'cached' : 'not cached'}`);
    return;
  }
  log(`tiles ready (${lanesMeta.length - todo.length} cached, ${todo.length} rendered); composing`);

  // Render the 2560x1440 2D composite in a fresh --disable-gpu browser so it never
  // contends with WebGL or crashes Chromium's GPU compositor.
  const compBrowser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  try {

    const totTokens = lanesMeta.reduce((a, l) => a + (l.tokens || 0), 0);
    const wallSec = raceRes?.wallSeconds ?? Math.max(0, ...lanesMeta.map((l) => l.seconds || 0));
    const peakTps = raceRes?.peakAggregateTokPerSec ?? null;
    const modelLabel = lanesMeta[0]?.label || raceCfg?.config?.label || raceCfg?.config?.model || 'Unknown Model';

    const tilesHtml = lanesMeta.map((l, idx) => {
      const s = shots[idx];
      const rankClass = l.rank === 1 ? 'r1' : l.rank === 2 ? 'r2' : l.rank === 3 ? 'r3' : '';
      const metaParts = [];
      if (s?.voxels) metaParts.push(`${s.voxels} voxels`);
      if (l.tokens != null) metaParts.push(`${fmtInt(l.tokens)} tok`);
      if (l.seconds != null) metaParts.push(fmtTime(l.seconds));
      if (l.size != null) metaParts.push(`${(l.size / 1024).toFixed(1)} KB`);
      return `
        <div class="tile" style="--c:${l.color}">
          <div class="img-wrap">
            ${s?.dataUrl ? `<img src="${s.dataUrl}" />` : `<div class="missing">${esc(s?.error || 'no preview')}</div>`}
            ${l.rank ? `<div class="rank ${rankClass}">${esc(ord(l.rank).toUpperCase())}</div>` : ''}
          </div>
          <div class="cap">
            <div class="t"><span class="num">${String(l.lane).padStart(2, '0')}</span><span class="name">${esc(l.name)}</span></div>
            <div class="meta">${esc(metaParts.join(' · ') || l.world)}</div>
          </div>
        </div>`;
    }).join('');

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      html, body { width: 2560px; height: 1440px; overflow: hidden; background: #0a0c12; color: #f2f4f8;
        font-family: "Inter", system-ui, -apple-system, "Segoe UI", sans-serif; }
      body { display: grid; grid-template-rows: 132px 1fr 44px; padding: 26px 34px 18px; gap: 18px;
        background: radial-gradient(1600px 600px at 50% -120px, rgba(80,110,255,.16), transparent 70%), #0a0c12; }
      header { display: flex; align-items: center; justify-content: space-between; padding: 0 6px; border-bottom: 1px solid rgba(255,255,255,.1); }
      .left h1 { font-size: 44px; font-weight: 800; letter-spacing: -.025em; }
      .left h1 span { background: linear-gradient(90deg, #c88d22, #ec6a2c, #e63cbf, #9f86f0, #3b8ef0, #1fb5a3, #35b061);
        -webkit-background-clip: text; background-clip: text; color: transparent; }
      .model { margin-top: 8px; display: inline-flex; align-items: center; gap: 10px; font: 600 18px "JetBrains Mono", ui-monospace, monospace;
        color: #d7deee; padding: 5px 14px; border-radius: 999px; background: rgba(255,255,255,.05); border: 1px solid rgba(255,255,255,.14); }
      .model i { width: 10px; height: 10px; border-radius: 50%; background: #35b061; box-shadow: 0 0 12px #35b061; }
      .totals { display: flex; gap: 42px; text-align: right; }
      .tot .k { font: 600 13px "JetBrains Mono", ui-monospace, monospace; color: #8b93a7; letter-spacing: .16em; }
      .tot .v { font: 800 36px "JetBrains Mono", ui-monospace, monospace; margin-top: 4px; letter-spacing: -.03em; }
      .tot .v.gold { color: #f5c542; }
      main { display: grid; grid-template-columns: repeat(4, 1fr); grid-template-rows: repeat(2, 1fr); gap: 18px; min-height: 0; }
      .tile { display: grid; grid-template-rows: 1fr auto; background: #11141d; border: 1px solid rgba(255,255,255,.11);
        border-radius: 14px; overflow: hidden; box-shadow: 0 14px 36px rgba(0,0,0,.45); }
      .img-wrap { position: relative; background: #05060a; overflow: hidden; }
      .img-wrap img { width: 100%; height: 100%; object-fit: cover; display: block; }
      .missing { width: 100%; height: 100%; display: grid; place-items: center; color: #6c7387; font: 600 16px ui-monospace, monospace; }
      .rank { position: absolute; top: 12px; left: 12px; padding: 5px 11px; border-radius: 8px; font: 800 16px "JetBrains Mono", ui-monospace, monospace;
        background: rgba(15,18,26,.86); color: #e2e8f4; border: 1px solid rgba(255,255,255,.22); backdrop-filter: blur(6px); }
      .rank.r1 { background: #f5c542; color: #111; border-color: #f5c542; }
      .rank.r2 { background: #c9d1dc; color: #111; border-color: #c9d1dc; }
      .rank.r3 { background: #d88a4b; color: #111; border-color: #d88a4b; }
      .cap { padding: 12px 16px 13px; background: linear-gradient(90deg, color-mix(in srgb, var(--c) 14%, #11141d), #11141d 65%);
        border-top: 1px solid rgba(255,255,255,.08); }
      .cap .t { display: flex; align-items: center; gap: 10px; }
      .cap .num { font: 800 15px "JetBrains Mono", ui-monospace, monospace; color: #0a0c12; background: var(--c); padding: 2px 8px; border-radius: 6px; }
      .cap .name { font-size: 21px; font-weight: 750; letter-spacing: -.015em; }
      .cap .meta { margin-top: 5px; font: 600 14px "JetBrains Mono", ui-monospace, monospace; color: #9aa3b8; }
      footer { display: flex; align-items: center; justify-content: space-between; font: 500 14px "JetBrains Mono", ui-monospace, monospace;
        color: #6b7387; padding: 0 6px; }
    </style></head><body>
      <header>
        <div class="left">
          <h1><span>8-World</span> Voxel Art Benchmark</h1>
          <div class="model"><i></i>${esc(modelLabel)}</div>
        </div>
        <div class="totals">
          ${peakTps != null ? `<div class="tot"><div class="k">PEAK AGGREGATE</div><div class="v">${esc(fmtInt(peakTps))} t/s</div></div>` : ''}
          <div class="tot"><div class="k">TOTAL OUTPUT</div><div class="v">${esc(fmtInt(totTokens))} tok</div></div>
          <div class="tot"><div class="k">WALL TIME</div><div class="v gold">${esc(fmtTime(wallSec))}</div></div>
        </div>
      </header>
      <main>${tilesHtml}</main>
      <footer>
        <span>Run ${esc(raceRes?.run || path.basename(runDir))} · 8 parallel agents</span>
        <span>github.com/ivanfioravanti/8-world-voxel-benchmark</span>
      </footer>
    </body></html>`;

    const sheetPage = await compBrowser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
    await sheetPage.setContent(html, { waitUntil: 'load' });
    await sheetPage.screenshot({ path: outFile, type: 'png', timeout: 30000 });
    await sheetPage.close();
    log('sheet written');
    console.log(JSON.stringify({ ok: true, outFile, seconds: Math.round((Date.now() - t0) / 100) / 10 }));
  } finally {
    await withTimeout(compBrowser.close(), 10000, 'closing composite browser').catch((e) => log(e.message));
    if (tempServer) tempServer.close();
  }
}

main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
