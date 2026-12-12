#!/usr/bin/env node
// Voxel Race — live visual harness for the 8-World Voxel Benchmark.
// One agent per world, all eight at once. Every agent talks to its model through
// this server's metering proxy, so tokens and tok/s are measured from the actual
// stream regardless of which agent CLI is used.

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mockHandler } from './lib/mock.mjs';
import {
  LEVEL_LABELS,
  buildCapabilities,
  normalizeLevel,
  toPiThinkingArg,
  probeUpstream,
  applyWireThinking,
  hasImageParts,
  stripImagesIfDisabled,
  pruneOldImages,
} from './lib/model-caps.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const CONFIG_PATH = path.resolve(argVal('--config', path.join(HERE, 'race.config.json')));
const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const PORT = Number(argVal('--port', cfg.port || 7090));
const HOST = argVal('--host', cfg.host || '127.0.0.1');
const SELF = `http://127.0.0.1:${PORT}`;

// CLI overrides so anyone can point voxel-race at any OpenAI-compatible endpoint
// without editing a JSON file:
//   ./race --upstream http://localhost:8000/v1 --model my-model [--api-key $OPENAI_API_KEY]
const normUpstream = (u) => (u && u !== 'mock' ? u.replace(/\/+$/, '').replace(/\/v1$/i, '') : u);
const cliUpstream = argVal('--upstream', null);
const cliModel = argVal('--model', null);
const cliApiKey = argVal('--api-key', null);
const cliLabel = argVal('--label', null);
const cliCommand = argVal('--command', null);
const cliThinking = argVal('--thinking', null);
const cliVision = args.includes('--vision') ? true : (args.includes('--no-vision') ? false : null);
if (cliUpstream) {
  cfg.upstream = normUpstream(cliUpstream);
  if (!cliCommand && (!cfg.command || cfg.command.includes('demo-agent.mjs'))) {
    cfg.command = 'node "$RACE_HARNESS/agents/openai-agent.mjs"';
  }
  if (cfg.apiKey == null && cliApiKey == null && process.env.OPENAI_API_KEY) {
    cfg.apiKey = '$OPENAI_API_KEY';
  }
}
if (cliModel) cfg.model = cliModel;
if (cliApiKey != null) cfg.apiKey = cliApiKey;
if (cliLabel) cfg.label = cliLabel;
else if (cliModel && !cfg.label?.includes(cliModel)) cfg.label = cliModel;
if (cliCommand) cfg.command = cliCommand;
if (args.includes('--no-tools')) cfg.env = { ...(cfg.env || {}), RACE_NO_TOOLS: '1' };

const WORLDS = [
  ['medieval-castle', 'Medieval Castle'],
  ['mediterranean-harbor', 'Mediterranean Harbor'],
  ['floating-sky-island', 'Floating Sky Island'],
  ['pirate-cove', 'Pirate Cove'],
  ['jungle-temple', 'Jungle Temple'],
  ['treehouse-village', 'Treehouse Village'],
  ['cyberpunk-alley', 'Cyberpunk Alley'],
  ['alpine-village', 'Alpine Village'],
];

const envRef = (v) => (typeof v === 'string' && v.startsWith('$') ? process.env[v.slice(1)] || '' : v || '');

// ---------------------------------------------------------------- lanes
const laneCfg = (cfg.lanes || WORLDS.map(([w]) => ({ world: w }))).slice(0, 8);
const lanes = laneCfg.map((lc, i) => {
  const w = WORLDS.find(([id]) => id === lc.world) || WORLDS[i];
  return {
    i, world: w[0], name: lc.name || w[1],
    model: lc.model || cfg.model || 'model',
    label: lc.label || lc.model || cfg.label || cfg.model || '',
    upstream: normUpstream(lc.upstream || cfg.upstream || 'mock'),
    apiKey: lc.apiKey ?? cfg.apiKey,
    command: lc.command || cfg.command,
    env: { ...(cfg.env || {}), ...(lc.env || {}) },
  };
});

let caps = buildCapabilities(cfg, lanes, null);
const settings = {
  thinking: normalizeLevel(cliThinking ?? cfg.thinking ?? cfg.env?.RACE_THINKING ?? cfg.env?.RACE_REASONING_EFFORT ?? 'default', caps.levels),
  vision: cliVision != null
    ? cliVision
    : (typeof cfg.vision === 'boolean' ? cfg.vision : String(cfg.env?.RACE_VISION ?? 'false').toLowerCase() === 'true'),
};

function getSettingsView() {
  return {
    thinking: settings.thinking,
    vision: settings.vision,
    levels: caps.levels,
    levelLabels: LEVEL_LABELS,
    family: caps.family,
    familyName: caps.familyName,
    visionSupported: caps.visionSupported,
    serverDetected: caps.serverDetected,
    serverEngine: caps.serverEngine,
    serverModelType: caps.serverModelType,
    serverReasoningParser: caps.serverReasoningParser,
    locked: run ? (run.phase === 'racing' || run.phase === 'countdown') : false,
  };
}

let probeDone = false;
async function refreshCapabilities() {
  const first = lanes[0];
  if (!first || first.upstream === 'mock') return false;
  const info = await probeUpstream(first.upstream, envRef(first.apiKey));
  if (!info || !info.probed) return false;
  probeDone = true;
  caps = buildCapabilities(cfg, lanes, info);
  settings.thinking = normalizeLevel(settings.thinking, caps.levels);
  if (caps.visionSupported === false) settings.vision = false;
  console.log(`detected model profile: ${caps.familyName} (${caps.family}) · thinking=[${caps.levels.join(', ')}] · vision=${caps.visionSupported ?? 'optional'}`);
  broadcast('settings', getSettingsView());
  return true;
}

let run = null; // the current race
function freshRun() {
  return {
    id: null, dir: null, phase: 'idle', // idle | countdown | racing | finished
    goAt: 0, endAt: 0,
    lanes: lanes.map((l) => ({
      tokensDone: 0, promptTokens: 0, requests: 0, inflight: new Set(),
      ratio: 1, genMs: 0, genTokens: 0, window: [], state: 'waiting', tool: '',
      done: false, finishAt: 0, exitCode: null, rank: 0, proc: null,
      file: null, tail: [], peak: 0, dir: null, hist: [], share: [],
    })),
    aggPeak: 0, aggHist: [],
  };
}
run = freshRun();

// ---------------------------------------------------------------- SSE to dashboards
const clients = new Set();
function broadcast(type, data) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}

// ---------------------------------------------------------------- metering
const WINDOW_MS = 4000;
const RATE_MIN_SPAN_MS = 1000;

function laneTokens(L) {
  let live = 0;
  for (const r of L.inflight) live += r.live + (r.bufferedEst || 0);
  return Math.round(L.tokensDone + live);
}

function laneRate(L, now) {
  if (L.done) return 0;
  if (L.window.length && now - L.window[0][0] >= WINDOW_MS) L.window = L.window.filter((e) => now - e[0] < WINDOW_MS);
  if (!L.window.length) return 0;
  let sum = 0, oldest = now; for (const [t, n] of L.window) { sum += n; if (t < oldest) oldest = t; }
  // Use the full window once a request has been streaming >= WINDOW_MS so a
  // mid-stream pause (e.g. chunked prefill on another lane) doesn't reset the
  // denominator to a tiny startup span and spike TPS on the next burst.
  let activeSince = 0;
  for (const r of L.inflight) {
    if (r.firstAt && (!activeSince || r.firstAt < activeSince)) activeSince = r.firstAt;
  }
  const elapsed = activeSince ? now - Math.min(oldest, activeSince) : WINDOW_MS;
  const span = Math.min(WINDOW_MS, Math.max(RATE_MIN_SPAN_MS, elapsed));
  return (sum / span) * 1000;
}

// Decode the JSON-string escapes inside streamed tool arguments so the panel
// shows the code being written instead of "\n" soup.
function makeUnescaper() {
  let pend = '';
  return (s) => {
    s = pend + s; pend = '';
    let out = '';
    for (let k = 0; k < s.length; k++) {
      const ch = s[k];
      if (ch !== '\\') { out += ch; continue; }
      if (k === s.length - 1) { pend = '\\'; break; }
      const nx = s[++k];
      if (nx === 'n') out += '\n'; else if (nx === 't') out += '  ';
      else if (nx === 'r') {} else if (nx === 'u') {
        const hex = s.slice(k + 1, k + 5);
        if (hex.length < 4) { pend = '\\u' + hex; break; }
        out += String.fromCharCode(parseInt(hex, 16) || 63); k += 4;
      } else out += nx;
    }
    return out;
  };
}

function newMeter(li) {
  const L = run.lanes[li];
  const r = { li, est: 0, live: 0, bufferedEst: 0, bufNoted: false, exact: null, prompt: null, firstAt: 0, lastAt: 0, unesc: makeUnescaper(), startAt: Date.now(), repTok: '', repCount: 0, repBuf: '', repSince: 0, onAbort: null, aborted: false };
  L.inflight.add(r); L.requests++;
  if (!L.done) L.state = 'prefill';
  return r;
}

const TAIL_CAP = 480;
function pushTail(L, kind, text) {
  if (!text) return;
  const last = L.tail[L.tail.length - 1];
  if (last && last.k === kind) {
    last.t += text;
    if (last.t.length > TAIL_CAP) last.t = last.t.slice(-TAIL_CAP);
  } else {
    L.tail.push({ k: kind, t: text.length > TAIL_CAP ? text.slice(-TAIL_CAP) : text });
  }
  while (L.tail.length > 6) L.tail.shift();
}

function detectPhraseLoop(buf) {
  // Detect any 4..160 char pattern (with at least one alphanumeric char) repeating
  // consecutively >= 8 times at the tail of buf (>= 96 chars total).
  const n = buf.length;
  if (n < 128) return null;
  for (let p = 4; p <= 160; p++) {
    const need = Math.max(8, Math.ceil(96 / p));
    if (p * need > n) break;
    const pat = buf.slice(n - p);
    if (!/[a-zA-Z0-9]/.test(pat)) continue;
    let ok = true;
    for (let k = 2; k <= need; k++) {
      if (buf.slice(n - p * k, n - p * (k - 1)) !== pat) { ok = false; break; }
    }
    if (ok) return { pat, reps: need };
  }
  return null;
}

function abortLoop(r, L, reason) {
  r.aborted = true;
  const msg = `\n[loop-guard] aborted runaway repetition (${reason})\n`;
  pushTail(L, 'call', msg);
  if (run.dir) fs.appendFile(path.join(run.dir, `lane-${r.li + 1}.log`), msg, () => {});
  r.onAbort();
}

function emit(r, kind, text) {
  if (!text || r.aborted) return;
  const L = run.lanes[r.li];
  // 1) Single-token loop guard (e.g. <|reserved_token_...|> x 80)
  if (text.length <= 48 && text.trim()) {
    if (text === r.repTok) {
      r.repCount++;
      if (r.repCount >= 80 && r.onAbort) {
        abortLoop(r, L, `${r.repCount}x ${JSON.stringify(text.slice(0, 32))}`);
        return;
      }
    } else {
      r.repTok = text;
      r.repCount = 1;
    }
  } else {
    r.repTok = '';
    r.repCount = 0;
  }
  // 2) Multi-token phrase loop guard (checked every ~128 chars over last 1600 chars)
  if (r.onAbort) {
    r.repBuf += text;
    r.repSince += text.length;
    if (r.repBuf.length > 1600) r.repBuf = r.repBuf.slice(-1600);
    if (r.repSince >= 128) {
      r.repSince = 0;
      const hit = detectPhraseLoop(r.repBuf);
      if (hit) {
        abortLoop(r, L, `${hit.reps}x phrase ${JSON.stringify(hit.pat.slice(0, 48))}`);
        return;
      }
    }
  }
  const now = Date.now();
  const prev = r.lastAt;
  if (!r.firstAt) r.firstAt = now;
  r.lastAt = now;
  // Local servers send ~1 token per chunk; batched/MTP chunks carry more.
  const est = text.length <= 5 ? 1 : Math.max(1, text.length / 3.8);
  r.est += est;
  const n = est * L.ratio;
  r.live += n;
  if (r.bufferedEst > 0) r.bufferedEst = Math.max(0, r.bufferedEst - n);
  r.bufNoted = false;
  // A server that holds tokens back (buffered tool arguments, non-streamed
  // replies) delivers them in one burst: spread the burst over the silent gap
  // it covers instead of reading it as an instantaneous spike.
  if (prev && n > 8 && now - prev > 150) {
    const k = Math.min(12, Math.ceil((now - prev) / 150));
    for (let j = 1; j <= k; j++) L.window.push([prev + ((now - prev) * j) / k, n / k]);
  } else L.window.push([now, n]);
  L.share.push([now, n]);
  if (!L.done) L.state = kind === 'tool' ? 'writing' : kind === 'think' ? 'thinking' : 'talking';
  if (est > 150 && run.dir) {
    fs.appendFile(path.join(run.dir, 'bursts.log'), `${new Date(now).toISOString()} lane ${r.li + 1} ${kind} chars=${text.length} est=${Math.round(est)} silentMs=${prev ? now - prev : 'first'} stream=${r.sse} ${JSON.stringify(text.slice(0, 80))}\n`, () => {});
  }
  const shown = kind === 'tool' ? r.unesc(text) : text;
  pushTail(L, kind, shown);
}

function endMeter(r) {
  const L = run.lanes[r.li];
  if (!L.inflight.has(r)) return;
  L.inflight.delete(r);
  const final = r.exact ?? r.live;
  if (r.exact != null && r.est > 20) L.ratio = 0.5 * L.ratio + 0.5 * (r.exact / r.est);
  L.tokensDone += final;
  if (r.prompt != null) L.promptTokens += r.prompt;
  if (r.firstAt && r.lastAt > r.firstAt) { L.genMs += r.lastAt - r.firstAt; L.genTokens += final; }
  if (!L.inflight.size && !L.done) L.state = 'tools';
}

function onEvent(r, o) {
  if (!o || typeof o !== 'object') return;
  const L = run.lanes[r.li];
  // OpenAI chat completions
  if (Array.isArray(o.choices)) {
    for (const c of o.choices) {
      const d = c.delta || c.message || {};
      emit(r, 'think', d.reasoning_content || d.reasoning || d.thinking);
      emit(r, 'text', typeof d.content === 'string' ? d.content : '');
      for (const tc of d.tool_calls || []) {
        if (tc.function?.name) { L.tool = tc.function.name; L.tail.push({ k: 'call', t: `\n▸ ${tc.function.name}\n` }); }
        emit(r, 'tool', tc.function?.arguments);
      }
    }
  }
  if (o.usage) {
    const u = o.usage;
    if (u.completion_tokens != null) r.exact = u.completion_tokens;
    if (u.output_tokens != null) r.exact = u.output_tokens;
    if (u.prompt_tokens != null) r.prompt = u.prompt_tokens;
    if (u.input_tokens != null) r.prompt = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  }
  switch (o.type) {
    // OpenAI Responses API
    case 'response.output_text.delta': emit(r, 'text', o.delta); break;
    case 'response.reasoning_text.delta':
    case 'response.reasoning_summary_text.delta': emit(r, 'think', o.delta); break;
    case 'response.function_call_arguments.delta':
    case 'response.custom_tool_call_input.delta': emit(r, 'tool', o.delta); break;
    case 'response.output_item.added':
      if (o.item?.name) { L.tool = o.item.name; L.tail.push({ k: 'call', t: `\n▸ ${o.item.name}\n` }); }
      break;
    case 'response.completed': case 'response.done':
      if (o.response?.usage) { r.exact = o.response.usage.output_tokens; r.prompt = o.response.usage.input_tokens; }
      break;
    // Anthropic Messages
    case 'message_start': if (o.message?.usage) onEvent(r, { usage: o.message.usage }); break;
    case 'content_block_start':
      if (o.content_block?.type === 'tool_use') { L.tool = o.content_block.name; L.tail.push({ k: 'call', t: `\n▸ ${o.content_block.name}\n` }); }
      break;
    case 'content_block_delta': {
      const d = o.delta || {};
      if (d.type === 'text_delta') emit(r, 'text', d.text);
      else if (d.type === 'thinking_delta') emit(r, 'think', d.thinking);
      else if (d.type === 'input_json_delta') emit(r, 'tool', d.partial_json);
      break;
    }
  }
  // llama.cpp final timings
  if (o.timings?.predicted_n != null && r.exact == null) r.exact = o.timings.predicted_n;
}

function makeSSEParser(r) {
  let buf = '';
  return (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try { onEvent(r, JSON.parse(data)); } catch {}
    }
  };
}

// ---------------------------------------------------------------- proxy
function laneFromRequest(req, url) {
  const m = url.pathname.match(/^\/lane\/(\d+)(\/.*)?$/);
  if (m) return { li: Number(m[1]) - 1, rest: m[2] || '/' };
  const h = req.headers['x-race-lane'];
  const auth = (req.headers.authorization || req.headers['x-api-key'] || '').replace(/^Bearer\s+/i, '');
  const k = auth.match(/^race-lane-(\d+)$/);
  const n = h ? Number(h) : k ? Number(k[1]) : NaN;
  if (n >= 1 && n <= 8) return { li: n - 1, rest: url.pathname };
  return null;
}

const MULTIMODAL_REJECT_RE = /multimodal|image.{0,32}not\s*support|does\s*not\s*support.{0,32}(image|vision|multimodal)|vision.{0,32}not\s*support|cannot\s*(read|process|accept)\s*image|no\s*vision/i;

function proxy(req, res, li, rest, search) {
  const lane = lanes[li];
  if (!lane) { res.writeHead(404); return res.end('no such lane'); }
  const base = lane.upstream === 'mock' ? `${SELF}/mock` : lane.upstream.replace(/\/$/, '');
  const target = new URL(base + rest + search);
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    let body = Buffer.concat(chunks);
    let parsedPayload = null;
    let hadImages = false;
    let isGen = req.method === 'POST' && /(chat\/completions|\/responses|\/messages|\/completions)$/.test(rest);
    if (isGen && body.length) {
      try {
        const j = JSON.parse(body.toString('utf8'));
        let mutated = false;
        if (/\/messages\/count_tokens$/.test(rest)) isGen = false;
        if (j.stream && /chat\/completions$/.test(rest) && !j.stream_options?.include_usage) {
          j.stream_options = { ...(j.stream_options || {}), include_usage: true };
          mutated = true;
        }
        if (isGen) {
          if (applyWireThinking(j, rest, caps, settings.thinking)) mutated = true;
          const allowVision = settings.vision && caps.visionSupported !== false;
          if (stripImagesIfDisabled(j, allowVision)) mutated = true;
          else if (allowVision && pruneOldImages(j, cfg.maxImagesPerRequest ?? 4)) mutated = true;
          hadImages = hasImageParts(j);
          parsedPayload = j;
        }
        if (mutated) body = Buffer.from(JSON.stringify(j));
      } catch {}
    }
    const baseHeaders = { ...req.headers };
    for (const h of ['host', 'connection', 'content-length', 'accept-encoding', 'x-race-lane', 'keep-alive', 'transfer-encoding']) delete baseHeaders[h];
    baseHeaders['x-race-lane'] = String(li + 1);
    const key = envRef(lane.apiKey);
    const sentKey = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || '';
    if (key) {
      if (baseHeaders['x-api-key']) baseHeaders['x-api-key'] = key; else baseHeaders.authorization = `Bearer ${key}`;
    } else if (/^race-lane-\d+$/.test(sentKey)) { delete baseHeaders.authorization; delete baseHeaders['x-api-key']; }
    const meter = isGen && run.phase !== 'idle' ? newMeter(li) : null;
    const mod = target.protocol === 'https:' ? https : http;
    let activeUp = null;
    // A client that leaves (lane reset, agent killed, or a request outside a race)
    // must take its upstream request with it; otherwise the server keeps generating
    // and holding memory for nobody.
    res.on('close', () => { if (res.writableFinished) return; if (meter) endMeter(meter); try { activeUp?.destroy(); } catch {} });

    function sendUpstream(reqBody, retriedNoVision) {
      const headers = { ...baseHeaders, 'content-length': String(reqBody.length) };
      const up = mod.request(target, { method: req.method, headers }, (ur) => {
        const h2 = { ...ur.headers }; delete h2['content-length']; delete h2.connection; delete h2['transfer-encoding'];
        // Safety net: if an upstream rejects a multimodal payload on a text-only
        // model, strip images, disable vision for the run, and retry transparently.
        if (!retriedNoVision && hadImages && parsedPayload && ur.statusCode >= 400 && ur.statusCode < 500) {
          const errChunks = [];
          ur.on('data', (c) => errChunks.push(c));
          ur.on('end', () => {
            const errBuf = Buffer.concat(errChunks);
            const errTxt = errBuf.toString('utf8');
            if (MULTIMODAL_REJECT_RE.test(errTxt) && stripImagesIfDisabled(parsedPayload, false)) {
              caps.visionSupported = false;
              settings.vision = false;
              broadcast('settings', getSettingsView());
              const note = `\n[proxy] upstream rejected multimodal input (${ur.statusCode}) — stripped images & retrying\n`;
              if (run.dir) fs.appendFile(path.join(run.dir, `lane-${li + 1}.log`), note, () => {});
              console.log(`lane ${li + 1}: upstream rejected multimodal input — stripped images and retrying`);
              sendUpstream(Buffer.from(JSON.stringify(parsedPayload)), true);
              return;
            }
            if (meter) endMeter(meter);
            res.writeHead(ur.statusCode, h2);
            res.end(errBuf);
          });
          ur.on('error', () => { if (meter) endMeter(meter); if (!res.headersSent) res.writeHead(502); res.end(); });
          return;
        }
        res.writeHead(ur.statusCode, h2);
        const sse = /event-stream/.test(ur.headers['content-type'] || '');
        if (meter) {
          meter.sse = sse;
          meter.onAbort = () => { try { up.destroy(); } catch {} try { res.end(); } catch {} endMeter(meter); };
        }
        const feed = meter && sse ? makeSSEParser(meter) : null;
        const jsonBuf = meter && !sse ? [] : null;
        // SSE keepalive: Loom and RCS servers hold a tool call's arguments until the call
        // is complete, so a big file write can send nothing for many minutes. pi fails a
        // stream after 360 s without data ("The operation timed out.", whatever its
        // httpIdleTimeoutMs) and redoes the whole turn. While upstream is silent between
        // events, send an SSE comment line, which SSE parsers ignore, so the client
        // connection never looks idle.
        let lastByteAt = Date.now(), atBoundary = true;
        const keepalive = sse ? setInterval(() => {
          if (res.writableEnded || meter?.aborted) return;
          if (atBoundary && Date.now() - lastByteAt >= 20000) { res.write(': keepalive\n\n'); lastByteAt = Date.now(); }
        }, 5000) : null;
        const stopKeepalive = () => { if (keepalive) clearInterval(keepalive); };
        res.on('close', stopKeepalive);
        ur.on('data', (c) => {
          if (meter?.aborted) return;
          res.write(c); lastByteAt = Date.now();
          if (sse) { const s = c.toString('utf8'); atBoundary = /\n\r?\n$/.test(s); }
          if (feed) feed(c.toString('utf8')); else if (jsonBuf) jsonBuf.push(c);
        });
        ur.on('end', () => {
          stopKeepalive();
          if (jsonBuf) { try { onEvent(meter, JSON.parse(Buffer.concat(jsonBuf).toString('utf8'))); } catch {} }
          if (meter) endMeter(meter);
          res.end();
        });
        ur.on('error', () => { stopKeepalive(); if (meter) endMeter(meter); res.end(); });
      });
      activeUp = up;
      up.on('error', (e) => {
        if (meter) endMeter(meter);
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `voxel-race proxy: upstream ${base} unreachable: ${e.message}` } }));
      });
      up.end(reqBody);
    }

    sendUpstream(body, false);
  });
}

// ---------------------------------------------------------------- race control
function ensureBenchmark() {
  const dir = path.resolve(HERE, cfg.benchmarkDir || 'bench');
  if (!fs.existsSync(path.join(dir, 'AGENTS.md'))) {
    execFileSync('git', ['clone', '--quiet', '--depth', '1', cfg.benchmarkRepo, dir], { stdio: 'inherit' });
  }
  return dir;
}

function prepareRun() {
  const src = ensureBenchmark();
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  run = freshRun();
  run.id = stamp;
  run.dir = path.resolve(HERE, cfg.runsDir || 'runs', stamp);
  fs.mkdirSync(run.dir, { recursive: true });
  lanes.forEach((l, i) => {
    const d = path.join(run.dir, `lane-${i + 1}-${l.world}`);
    execFileSync('git', ['clone', '--quiet', '--no-hardlinks', src, d]);
    run.lanes[i].dir = d;
  });
  fs.writeFileSync(path.join(run.dir, 'race-config.json'), JSON.stringify({ config: cfg, lanes, settings: getSettingsView() }, null, 2));
}

function fill(tpl, l, i) {
  return tpl.replaceAll('{world}', l.world).replaceAll('{name}', l.name).replaceAll('{lane}', String(i + 1)).replaceAll('{model}', l.model);
}

function launchLane(i) {
  const l = lanes[i], L = run.lanes[i];
  if (!l.command) { L.state = 'external'; return; }
  const prompt = fill(cfg.prompt, l, i);
  const piThink = toPiThinkingArg(settings.thinking, caps);
  const effectiveReasoning = (caps.family === 'none' || settings.thinking === 'off')
    ? 'false'
    : String(l.env.RACE_REASONING ?? cfg.env?.RACE_REASONING ?? 'true');
  const env = {
    ...process.env, ...Object.fromEntries(Object.entries(l.env).map(([k, v]) => [k, fill(String(v), l, i)])),
    RACE_LANE: String(i + 1), RACE_WORLD: l.world, RACE_NAME: l.name, RACE_MODEL: l.model,
    RACE_PROMPT: prompt, RACE_DIR: L.dir, RACE_HARNESS: HERE,
    RACE_BASE_URL: `${SELF}/lane/${i + 1}`, RACE_OPENAI_BASE_URL: `${SELF}/lane/${i + 1}/v1`,
    RACE_API_KEY: `race-lane-${i + 1}`,
    RACE_REASONING: effectiveReasoning,
    RACE_THINKING: piThink,
    RACE_THINKING_LEVEL: settings.thinking,
    RACE_THINKING_FORMAT: caps.piFormat || '',
    RACE_THINKING_LEVEL_MAP: caps.piLevelMap ? JSON.stringify(caps.piLevelMap) : '',
    RACE_REASONING_EFFORT: settings.thinking === 'default' ? '' : (settings.thinking === 'off' ? 'none' : (settings.thinking === 'on' ? 'high' : settings.thinking)),
    RACE_VISION: settings.vision ? 'true' : 'false',
  };
  const log = fs.openSync(path.join(run.dir, `lane-${i + 1}.log`), 'a');
  const cmd = fill(l.command, l, i);
  fs.writeSync(log, `$ ${cmd}\n\n`);
  const p = spawn('bash', ['-c', cmd], { cwd: L.dir, env, stdio: ['ignore', log, log], detached: true });
  L.proc = p; L.state = 'prefill';
  p.on('exit', (code) => { L.exitCode = code; L.proc = null; finishLane(i, code === 0 ? 'done' : 'failed'); });
}

function finishLane(i, how = 'done') {
  const L = run.lanes[i];
  if (L.done || run.phase === 'idle' || run.phase === 'countdown') return;
  L.done = true; L.finishAt = Date.now(); L.state = how;
  if (how === 'done') L.rank = run.lanes.filter((x) => x.rank).length + 1;
  if (run.lanes.every((x) => x.done)) {
    run.phase = 'finished'; run.endAt = Date.now(); writeResults(); broadcast('settings', getSettingsView());
    // Worlds that finished earlier already have tiles; the sheet renders only what is left.
    tileQueue.length = 0;
    if (tileProc) sheetAfterTiles = true; else generateContactSheet(true);
  } else {
    queueTile(i + 1);
  }
}

// Render each world's sheet tile as soon as its lane finishes, one at a time and at
// low CPU priority so the lanes still racing are not slowed.
const tileQueue = [];
let tileProc = null;
let sheetAfterTiles = false;
function queueTile(lane) {
  if (!run.dir || tileQueue.includes(lane)) return;
  tileQueue.push(lane);
  pumpTiles();
}
function pumpTiles() {
  if (tileProc || !tileQueue.length || !run.dir) return;
  const lane = tileQueue.shift();
  const child = spawn(process.execPath, [path.join(HERE, 'lib', 'contact-sheet.mjs'), '--run', run.dir, '--tile', String(lane)], { stdio: ['ignore', 'ignore', 'pipe'] });
  try { os.setPriority(child.pid, 10); } catch {}
  child.stderr.on('data', () => {});
  const killer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 120000);
  tileProc = child;
  child.on('exit', () => {
    clearTimeout(killer);
    if (tileProc === child) tileProc = null;
    if (sheetAfterTiles) { sheetAfterTiles = false; generateContactSheet(true); } else pumpTiles();
  });
}
function stopTiles() {
  tileQueue.length = 0; sheetAfterTiles = false;
  if (tileProc) { try { tileProc.kill('SIGKILL'); } catch {} tileProc = null; }
}

function unfinishLane(i) {
  const L = run.lanes[i];
  if (!L.done) return;
  const r = L.rank;
  L.done = false; L.finishAt = 0; L.state = L.proc ? 'tools' : 'waiting'; L.rank = 0;
  if (r) for (const x of run.lanes) if (x.rank > r) x.rank--;
  if (run.phase === 'finished') { run.phase = 'racing'; run.endAt = 0; }
}

function writeResults() {
  if (!run.dir) return;
  const out = {
    benchmark: '8-World Voxel Art Benchmark', harness: 'voxel-race', run: run.id,
    startedAt: new Date(run.goAt).toISOString(), wallSeconds: ((run.endAt || Date.now()) - run.goAt) / 1000,
    peakAggregateTokPerSec: Math.round(run.aggPeak * 10) / 10,
    thinking: settings.thinking,
    thinkingFamily: caps.family,
    vision: settings.vision,
    lanes: lanes.map((l, i) => {
      const L = run.lanes[i];
      return {
        lane: i + 1, world: l.world, model: l.model, upstream: l.upstream,
        outputTokens: Math.round(L.tokensDone), promptTokens: L.promptTokens, requests: L.requests,
        seconds: L.finishAt ? (L.finishAt - run.goAt) / 1000 : null, rank: L.rank || null, exitCode: L.exitCode,
        avgDecodeTokPerSec: L.genMs ? Math.round((L.genTokens / L.genMs) * 10000) / 10 : null,
        peakTokPerSec: Math.round(L.peak * 10) / 10,
        fileBytes: L.file?.size ?? null,
      };
    }),
  };
  fs.writeFileSync(path.join(run.dir, 'race-results.json'), JSON.stringify(out, null, 2));
}

function startRace() {
  if (run.phase === 'countdown' || run.phase === 'racing') return;
  prepareRun();
  run.phase = 'countdown';
  run.goAt = Date.now() + (cfg.countdown ?? 3) * 1000;
  broadcast('hello', snapshot());
  setTimeout(() => {
    if (run.phase !== 'countdown') return;
    run.phase = 'racing'; run.goAt = Date.now();
    lanes.forEach((_, i) => launchLane(i));
  }, run.goAt - Date.now());
}

function stopAll() {
  for (const L of run.lanes) if (L.proc) { try { process.kill(-L.proc.pid, 'SIGTERM'); } catch {} }
}

let sheetState = { busy: false, ready: false, error: null, v: 0 };
let sheetRerun = false;
function activeRunDir() {
  if (run.dir) return run.dir;
  // Several dashboards share runs/: only ever pick this dashboard's own newest race.
  try {
    const runsRoot = path.resolve(HERE, cfg.runsDir || 'runs');
    for (const d of fs.readdirSync(runsRoot).sort().reverse()) {
      try {
        const rc = JSON.parse(fs.readFileSync(path.join(runsRoot, d, 'race-config.json'), 'utf8'));
        if ((rc.config || rc).port === cfg.port) return path.join(runsRoot, d);
      } catch {}
    }
  } catch {}
  return null;
}
function generateContactSheet(force = false) {
  const dir = activeRunDir();
  if (!dir) return;
  const out = path.join(dir, 'contact-sheet.png');
  // Never start a second render over a running one, and don't report an older file as done meanwhile.
  if (sheetState.busy) { if (force) sheetRerun = true; return; }
  if (!force && fs.existsSync(out)) {
    sheetState = { busy: false, ready: true, error: null, v: sheetState.v + 1 };
    broadcast('sheet', sheetState);
    return;
  }
  sheetRerun = false;
  if (run.dir) writeResults();
  sheetState = { busy: true, ready: fs.existsSync(out), error: null, v: sheetState.v, startedAt: Date.now() };
  broadcast('sheet', sheetState);
  const child = spawn(process.execPath, [path.join(HERE, 'lib', 'contact-sheet.mjs'), '--run', dir, '--base', SELF], { stdio: ['ignore', 'pipe', 'pipe'] });
  let errTxt = '';
  child.stderr.on('data', (d) => { errTxt += d.toString(); });
  // The script limits itself; this is the backstop so "busy" can never stick.
  const killer = setTimeout(() => { errTxt += '\ncontact sheet killed after 5 min'; try { child.kill('SIGKILL'); } catch {} }, 300000);
  child.on('exit', (code) => {
    clearTimeout(killer);
    const lastErr = errTxt.split('\n').filter((l) => l.trim() && !l.startsWith('[sheet ')).join('\n').trim();
    sheetState = { busy: false, ready: code === 0 && fs.existsSync(out), error: code === 0 ? null : (lastErr.slice(-240) || `exit ${code}`), v: sheetState.v + 1 };
    broadcast('sheet', sheetState);
    if (sheetRerun) generateContactSheet(true);
  });
}

function resetRace() { stopAll(); stopTiles(); run = freshRun(); sheetState = { busy: false, ready: false, error: null, v: 0 }; broadcast('hello', snapshot()); }

// ---------------------------------------------------------------- file watcher
function pollFiles() {
  if (!run.dir) return;
  run.lanes.forEach((L, i) => {
    const f = path.join(L.dir, lanes[i].world, 'index.html');
    let st; try { st = fs.statSync(f); } catch { return; }
    if (L.file && L.file.mtime === st.mtimeMs && L.file.size === st.size) return;
    let txt = ''; try { txt = fs.readFileSync(f, 'utf8'); } catch { return; }
    L.file = { mtime: st.mtimeMs, size: st.size, lines: txt.split('\n').length, complete: /<\/html>\s*$/i.test(txt.trim()) || /<\/html>/i.test(txt.slice(-400)), v: (L.file?.v || 0) + 1 };
    broadcast('file', { lane: i, ...L.file });
  });
}
setInterval(pollFiles, 400);

// ---------------------------------------------------------------- server-side counter (cross-check)
// vLLM / llama.cpp expose a cumulative generated-token counter; SGLang exposes
// live `sglang:gen_throughput` (its `generation_tokens_total` only increments on
// request completion, so diffing it reads 0 during long generations).
const METRIC_RE = /^(vllm:generation_tokens_total|llamacpp:tokens_predicted_total|loom_serve_server_output_tokens_total)(\{[^}]*\})?\s+([0-9.eE+]+)/;
const GAUGE_RE = /^sglang:gen_throughput(\{[^}]*\})?\s+([0-9.eE+]+)/;
let serverRate = null; const serverHist = [];
const metricsUrls = [...new Set(lanes.map((l) => l.upstream).filter((u) => u !== 'mock'))].map((u) => cfg.metricsUrl || u.replace(/\/$/, '') + '/metrics');
async function pollMetrics() {
  if (!metricsUrls.length || cfg.metricsUrl === false) return;
  let total = 0, okCounter = false, gaugeSum = 0, okGauge = false;
  for (const u of metricsUrls) {
    try {
      const txt = await (await fetch(u, { signal: AbortSignal.timeout(2000) })).text();
      // Halogen exposes llamacpp:tokens_predicted_total, but only increments it
      // on request completion (not live per token); skip it so we fall back to
      // live proxy stream metering instead of reading 0-5 t/s during long turns.
      const isHalogen = /^halogen:/m.test(txt);
      for (const line of txt.split('\n')) {
        const gm = line.match(GAUGE_RE);
        if (gm) { gaugeSum += Number(gm[2]); okGauge = true; continue; }
        if (isHalogen) continue;
        const m = line.match(METRIC_RE);
        if (m) { total += Number(m[3]); okCounter = true; }
      }
    } catch {}
  }
  if (okGauge) { serverRate = Math.max(0, gaugeSum); return; }
  if (!okCounter) { serverRate = null; return; }
  const now = Date.now(); serverHist.push([now, total]);
  while (serverHist.length > 2 && now - serverHist[0][0] > 3500) serverHist.shift();
  const [t0, v0] = serverHist[0];
  serverRate = now > t0 ? Math.max(0, ((total - v0) / (now - t0)) * 1000) : null;
}
setInterval(pollMetrics, 500);

// ---------------------------------------------------------------- ticks
// With a server-side counter, the gauge shows the server's true generation rate
// and lane speeds are that rate split by each generating lane's share of the
// tokens received over the last 10 s. This keeps lane speeds live even when the
// server delivers a lane's stream in bursts (e.g. vLLM tool parsers under load).
const SHARE_MS = 4000;
const BUFFERED_SILENT_MS = 1200;
function latestMeter(L) {
  let m = null;
  for (const r of L.inflight) m = r;
  return m;
}
function laneRates(now) {
  const raw = run.lanes.map((L) => laneRate(L, now));
  const rawAgg = raw.reduce((a, b) => a + b, 0);
  const buffered = new Set();
  if (serverRate == null || run.phase !== 'racing' || (serverRate <= 0 && rawAgg > 0)) {
    return { rates: raw, agg: rawAgg, source: 'proxy', buffered };
  }
  const sums = run.lanes.map((L) => {
    if (L.share.length && now - L.share[0][0] > SHARE_MS) L.share = L.share.filter((e) => now - e[0] <= SHARE_MS);
    if (L.done || !L.inflight.size) return 0;
    let sum = 0; for (const [, n] of L.share) sum += n;
    return sum;
  });
  const streamingSums = sums.filter((s) => s > 0);
  const avgStreamW = streamingSums.length
    ? streamingSums.reduce((a, b) => a + b, 0) / streamingSums.length
    : 1;
  const hiddenExtra = serverRate > rawAgg + 5;
  const w = run.lanes.map((L, i) => {
    if (L.done || !L.inflight.size) return 0;
    if (sums[i] > 0) return Math.min(sums[i], avgStreamW * 2);
    const m = latestMeter(L);
    // A lane that already started streaming and then went SSE-silent (e.g. Loom
    // or Halogen buffering a large <tool_call> until EOS) is still decoding at
    // the server; give it an equal share of the live server rate instead of 0.
    if (m && m.firstAt && now - m.lastAt >= BUFFERED_SILENT_MS) {
      buffered.add(i);
      return avgStreamW;
    }
    if (m && !m.firstAt && hiddenExtra && now - m.startAt >= 3000) {
      buffered.add(i);
      return avgStreamW;
    }
    return streamingSums.length ? 0 : 1;
  });
  const tot = w.reduce((a, b) => a + b, 0);
  return { rates: w.map((x) => (tot ? (serverRate * x) / tot : 0)), agg: tot ? serverRate : 0, source: 'server', buffered };
}

function laneView(i, now, rate) {
  const L = run.lanes[i];
  return {
    tokens: laneTokens(L), rate: Math.round(rate * 10) / 10,
    avg: L.genMs > 1500 ? Math.round((L.genTokens / L.genMs) * 10000) / 10 : null,
    state: L.state, tool: L.tool, done: L.done, rank: L.rank, finishAt: L.finishAt,
    peak: Math.round(L.peak * 10) / 10, requests: L.requests, exitCode: L.exitCode,
  };
}

function snapshot() {
  const now = Date.now();
  return {
    title: cfg.title || '8-World Voxel Benchmark', subtitle: cfg.subtitle || '', now,
    phase: run.phase, goAt: run.goAt, endAt: run.endAt, aggPeak: run.aggPeak, gaugeMax: cfg.gaugeMax || null,
    lanes: lanes.map((l, i) => ({ world: l.world, name: l.name, model: l.model, label: l.label, ...laneView(i, now, 0), file: run.lanes[i].file, hist: run.lanes[i].hist })),
    aggHist: run.aggHist,
    sheet: sheetState,
    settings: getSettingsView(),
  };
}

let lastHist = 0;
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dtSec = Math.min(1, Math.max(0, (now - lastTick) / 1000));
  lastTick = now;
  const lr = laneRates(now);
  for (const i of lr.buffered) {
    const L = run.lanes[i];
    const m = latestMeter(L);
    const r = lr.rates[i];
    if (m && r > 1) {
      m.bufferedEst += r * dtSec;
      if (!L.done && m.firstAt) L.state = 'writing';
      if (!m.bufNoted && now - (m.lastAt || m.startAt) >= 2500) {
        m.bufNoted = true;
        pushTail(L, 'call', '\n▸ writing tool call (buffered by server)…\n');
      }
    }
  }
  const views = lanes.map((_, i) => laneView(i, now, lr.rates[i]));
  const agg = lr.agg;
  views.forEach((v, i) => {
    const L = run.lanes[i];
    if (v.rate > L.peak) L.peak = v.rate;
    const segs = L.tail.splice(0);
    v.tail = segs;
  });
  if (agg > run.aggPeak) run.aggPeak = agg;
  if (run.phase === 'racing' && now - lastHist >= 500) {
    lastHist = now;
    run.aggHist.push(Math.round(agg));
    views.forEach((v, i) => run.lanes[i].hist.push(Math.round(v.rate)));
  }
  broadcast('tick', { now, source: lr.source, phase: run.phase, goAt: run.goAt, endAt: run.endAt, agg: Math.round(agg * 10) / 10, aggPeak: Math.round(run.aggPeak), lanes: views });
}, 200);

// ---------------------------------------------------------------- http
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.woff2': 'font/woff2' };
function serveFile(res, root, rel) {
  const f = path.resolve(root, '.' + decodeURIComponent(rel));
  if (!f.startsWith(path.resolve(root))) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, SELF);
  const p = url.pathname;
  if (p.startsWith('/mock/')) return mockHandler(req, res, { lanes, speed: cfg.demoSpeed || 1 });
  const lane = laneFromRequest(req, url);
  if (lane) return proxy(req, res, lane.li, lane.rest, url.search);
  if (p === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`event: hello\ndata: ${JSON.stringify(snapshot())}\n\n`);
    clients.add(res); req.on('close', () => clients.delete(res));
    return;
  }
  if (p === '/api/settings' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, settings: getSettingsView() }));
  }
  if (p.startsWith('/api/') && req.method === 'POST') {
    if (p === '/api/settings') {
      const bufs = [];
      req.on('data', (c) => bufs.push(c));
      req.on('end', () => {
        if (run.phase === 'racing' || run.phase === 'countdown') {
          res.writeHead(409, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'cannot change settings during an active race', settings: getSettingsView() }));
        }
        try {
          const j = JSON.parse(Buffer.concat(bufs).toString('utf8') || '{}');
          if (j.thinking !== undefined) settings.thinking = normalizeLevel(j.thinking, caps.levels);
          if (typeof j.vision === 'boolean') settings.vision = caps.visionSupported === false ? false : j.vision;
        } catch {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: false, error: 'invalid json' }));
        }
        const view = getSettingsView();
        broadcast('settings', view);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, settings: view }));
      });
      return;
    }
    const m = p.match(/^\/api\/lane\/(\d+)\/(done|undone)$/);
    if (p === '/api/start') startRace();
    else if (p === '/api/reset') resetRace();
    else if (p === '/api/contact-sheet') { generateContactSheet(url.searchParams.get('force') === '1'); res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, sheet: sheetState })); }
    else if (m) { const i = Number(m[1]) - 1; if (m[2] === 'done') finishLane(i, 'done'); else unfinishLane(i); }
    else { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, phase: run.phase, run: run.id }));
  }
  if (p === '/api/contact-sheet.png') {
    const dir = activeRunDir();
    if (!dir) { res.writeHead(404); return res.end('no run'); }
    return serveFile(res, dir, '/contact-sheet.png');
  }
  const pv = p.match(/^\/preview\/(\d+)(\/.*)$/);
  if (pv) { const L = run.lanes[Number(pv[1]) - 1]; if (!L?.dir) { res.writeHead(404); return res.end(); } return serveFile(res, L.dir, pv[2]); }
  if (p === '/') return serveFile(res, path.join(HERE, 'public'), '/index.html');
  return serveFile(res, path.join(HERE, 'public'), p);
});

// Optional helper process that lives as long as the harness (e.g. an SSH tunnel to the model host).
let sidecar = null;
if (cfg.sidecar) {
  sidecar = spawn('bash', ['-c', `exec ${cfg.sidecar}`], { stdio: ['ignore', 'inherit', 'inherit'] });
  sidecar.on('exit', (c) => { console.log(`sidecar exited (${c}): ${cfg.sidecar}`); sidecar = null; });
}

server.listen(PORT, HOST, () => {
  console.log(`voxel-race on http://${HOST}:${PORT}  (upstream: ${[...new Set(lanes.map((l) => l.upstream))].join(', ')})`);
  console.log(`settings: profile=${caps.familyName} thinking=${settings.thinking} [${caps.levels.join('|')}] vision=${settings.vision ? 'on' : 'off'}`);
  // Probe upstream right away and retry briefly while an SSH sidecar binds
  refreshCapabilities().then((ok) => {
    if (ok) return;
    for (const ms of [1200, 3000, 6500]) {
      setTimeout(() => { if (!probeDone) refreshCapabilities(); }, ms);
    }
  });
  if (args.includes('--go')) setTimeout(startRace, 1500);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stopAll(); if (sidecar) sidecar.kill(); if (run.phase !== 'idle') writeResults(); process.exit(0); });
