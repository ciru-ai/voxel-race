// Built-in mock OpenAI-compatible model for demo mode. Streams a plan, then a
// `write` tool call with a real voxel scene, then an `edit`, then a summary, at a
// different speed per lane so the race has a spread.
import { demoWorld } from './demo-scene.mjs';

const BASE_TPS = [52, 41, 63, 47, 36, 58, 44, 69];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toks = (s) => s.match(/[A-Za-z]{1,4}|\s{1,4}|[0-9]{1,3}|[^A-Za-z0-9\s]/g) || [];

const THINK = (name) => `The prompt asks for ${name.toLowerCase()} as a single self-contained HTML file. I'll build it with a small canvas voxel engine so there are no CDN imports to break: a heightmap terrain, a few parametric builders for the landmark structures, and a painter's-sorted orthographic renderer with a slow auto-orbit. Palette first, then structures, then the animated details (water shimmer, emissive lights). After writing it I'll check the voxel count and add one more pass of detail.`;

export function mockHandler(req, res, { lanes, speed }) {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', async () => {
    if (!/chat\/completions$/.test(new URL(req.url, 'http://x').pathname)) { res.writeHead(404); return res.end(); }
    let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
    const li = Math.max(0, Number(req.headers['x-race-lane'] || 1) - 1);
    const lane = lanes[li] || lanes[0];
    const turn = (body.messages || []).filter((m) => m.role === 'tool').length;
    const { html, extra } = demoWorld(lane.world);
    const file = `${lane.world}/index.html`;
    let think, tool = null, text = '';
    if (turn === 0) { think = THINK(lane.name); tool = { name: 'write', args: JSON.stringify({ path: file, content: html }) }; }
    else if (turn === 1) { think = `The base scene is in. It reads a bit sparse up close, so I'll add a detail pass the prompt calls for.`; tool = { name: 'edit', args: JSON.stringify({ path: file, old_text: '// @more', new_text: '// @more\n' + extra }) }; }
    else { think = 'Both passes are written; the file is self-contained with no external requests.'; text = `Built ${file}: a single-file canvas voxel world with an auto-orbiting camera and animated details.`; }

    const id = 'chatcmpl-demo-' + Date.now();
    const out = (delta, extraFields = {}) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', model: lane.model, choices: [{ index: 0, delta, finish_reason: null }], ...extraFields })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    let closed = false; res.on('close', () => { closed = true; });

    await sleep((350 + turn * 250 + Math.random() * 300) / speed); // prefill
    const tps0 = BASE_TPS[li % 8] * speed;
    let n = 0; const t0 = Date.now(); let due = t0;
    const pace = async () => {
      n++;
      const tps = tps0 * (1 + 0.12 * Math.sin((Date.now() - t0) / 1700 + li));
      due += 1000 / tps;
      const wait = due - Date.now();
      if (wait > 1) await sleep(wait);
    };
    for (const t of toks(think)) { if (closed) return; out({ reasoning_content: t }); await pace(); }
    if (tool) {
      out({ tool_calls: [{ index: 0, id: 'call_' + turn, type: 'function', function: { name: tool.name, arguments: '' } }] });
      for (const t of toks(tool.args)) { if (closed) return; out({ tool_calls: [{ index: 0, function: { arguments: t } }] }); await pace(); }
    }
    for (const t of toks(text)) { if (closed) return; out({ content: t }); await pace(); }
    res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: tool ? 'tool_calls' : 'stop' }] })}\n\n`);
    if (body.stream_options?.include_usage) res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 900 + turn * 2600, completion_tokens: n, total_tokens: 900 + turn * 2600 + n } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });
}
