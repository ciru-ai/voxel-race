#!/usr/bin/env node
// Fast, non-hanging browser self-check for a Voxel Race scene.
// Serves the workspace on an ephemeral local port, opens <world>/index.html in
// Playwright Chromium, reports any pageerror/console.error, saves a preview PNG
// (for vision models to inspect), and exits cleanly with zero lingering servers.
//
// Usage: node "$RACE_HARNESS/lib/check-scene.mjs" <world>/index.html [--screenshot <path>]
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
  throw new Error('playwright not found');
}

const args = process.argv.slice(2);
const targetRel = args.find((a) => !a.startsWith('--'));
if (!targetRel) {
  console.error('Usage: node check-scene.mjs <world>/index.html [--screenshot <out.png>]');
  process.exit(2);
}
const ssIdx = args.indexOf('--screenshot');
const targetAbs = path.resolve(process.cwd(), targetRel);
if (!fs.existsSync(targetAbs)) {
  console.error(`ERROR: file not found: ${targetRel}`);
  process.exit(1);
}
const rootDir = process.cwd();
const relUrl = '/' + path.relative(rootDir, targetAbs).split(path.sep).join('/');
const outPng = ssIdx >= 0 && args[ssIdx + 1]
  ? path.resolve(process.cwd(), args[ssIdx + 1])
  : path.join(path.dirname(targetAbs), 'preview.png');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
};

const srv = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  const f = path.resolve(rootDir, '.' + decodeURIComponent(u.pathname));
  if (!f.startsWith(rootDir)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
    res.end(data);
  });
});

let browser = null;
try {
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  const { chromium } = loadPlaywright();
  browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--enable-webgl', '--ignore-gpu-blocklist'],
  });
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${(e.stack || e.message).split('\n').slice(0, 2).join(' | ')}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`CONSOLE_ERROR: ${m.text()}`); });

  await page.goto(`http://127.0.0.1:${port}${relUrl}`, { waitUntil: 'domcontentloaded', timeout: 12000 });
  await page.waitForTimeout(1600);

  const info = await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('canvas')];
    const okCanvas = canvases.some((c) => c.width > 0 && c.height > 0);
    return { canvases: canvases.length, okCanvas };
  });

  const explicitShot = ssIdx >= 0 && Boolean(args[ssIdx + 1]);
  const wantShot = explicitShot || String(process.env.RACE_VISION || '').toLowerCase() !== 'false';
  if (wantShot) await page.screenshot({ path: outPng, type: 'png', timeout: 10000 });
  await ctx.close();

  const previewNote = wantShot ? ` · preview=${path.relative(rootDir, outPng)}` : '';
  if (errors.length) {
    console.log(`FAIL (${errors.length} error(s))${previewNote}`);
    for (const e of errors.slice(0, 8)) console.log('  ' + e);
    process.exitCode = 1;
  } else if (!info.okCanvas) {
    console.log(`FAIL (no rendered <canvas> found)${previewNote}`);
    process.exitCode = 1;
  } else {
    console.log(`OK · canvases=${info.canvases} · zero errors${previewNote}`);
  }
} catch (e) {
  console.error(`FAIL: ${e.message}`);
  process.exitCode = 1;
} finally {
  if (browser) await browser.close().catch(() => {});
  srv.close();
}
