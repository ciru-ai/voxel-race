#!/usr/bin/env node
// Universal zero-dependency OpenAI-compatible agent for Voxel Race.
// Works with any /v1/chat/completions endpoint (vLLM, SGLang, llama.cpp,
// Ollama, LM Studio, OpenAI, OpenRouter, etc.).
//
// Tools: read, write, edit, list (sandboxed to the lane workspace).
// Fallback: if a model returns a complete HTML document in its message content
// without calling `write` (or when RACE_NO_TOOLS=1), extracts and saves it to
// `<RACE_WORLD>/index.html` automatically.
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.RACE_OPENAI_BASE_URL || '').replace(/\/+$/, '');
const model = process.env.RACE_MODEL || 'main';
const apiKey = process.env.RACE_API_KEY || 'race';
const world = process.env.RACE_WORLD || '';
const rootDir = process.cwd();
const maxTurns = Number(process.env.RACE_MAX_TURNS || 12);
const maxTokens = process.env.RACE_MAX_TOKENS ? Number(process.env.RACE_MAX_TOKENS) : undefined;
const temperature = process.env.RACE_TEMPERATURE != null && process.env.RACE_TEMPERATURE !== '' ? Number(process.env.RACE_TEMPERATURE) : undefined;
const reasoningEffort = process.env.RACE_REASONING_EFFORT || '';
const visionEnabled = process.env.RACE_VISION === '1' || String(process.env.RACE_VISION || '').toLowerCase() === 'true';
const noTools = process.env.RACE_NO_TOOLS === '1' || process.env.RACE_NO_TOOLS === 'true';
const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

if (!base) {
  console.error('RACE_OPENAI_BASE_URL is required');
  process.exit(1);
}

function safePath(rel) {
  const resolved = path.resolve(rootDir, rel);
  if (!resolved.startsWith(rootDir + path.sep) && resolved !== rootDir) {
    throw new Error(`path escapes workspace: ${rel}`);
  }
  return resolved;
}

const tools = [
  {
    type: 'function',
    function: {
      name: 'read',
      description: 'Read a text file in the workspace',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative path to read' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write',
      description: 'Write a complete text file in the workspace (creates parent directories)',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative path to write' },
          content: { type: 'string', description: 'Full file content' },
        },
        required: ['path', 'content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit',
      description: 'Replace an exact substring in an existing file',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string' },
          new_text: { type: 'string' },
        },
        required: ['path', 'old_text', 'new_text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list',
      description: 'List files in a workspace directory',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative directory path (default ".")' } },
      },
    },
  },
];

// Preload prompt context when noTools=true so non-tool-calling endpoints work in 1 turn.
function buildInitialMessages() {
  const prompt = process.env.RACE_PROMPT || `Build ${world}/index.html.`;
  if (!noTools) {
    return [{ role: 'user', content: prompt }];
  }
  let extra = '';
  for (const rel of ['AGENTS.md', world ? `${world}/prompt.md` : '']) {
    if (!rel) continue;
    try {
      const txt = fs.readFileSync(safePath(rel), 'utf8');
      extra += `\n\n--- ${rel} ---\n${txt}`;
    } catch {}
  }
  return [
    {
      role: 'system',
      content: 'You are an expert 3D WebGL/Three.js voxel artist. Return a single complete, self-contained HTML document inside one ```html ... ``` code block.',
    },
    { role: 'user', content: prompt + extra },
  ];
}

function extractHtml(text) {
  if (!text) return null;
  const fenced = [...text.matchAll(/```(?:html)?\s*\n([\s\S]*?)```/gi)]
    .map((m) => m[1].trim())
    .filter((s) => /<html|<!doctype html/i.test(s));
  if (fenced.length) return fenced[fenced.length - 1];
  const m = text.match(/(<!doctype html[\s\S]*<\/html>|<html[\s\S]*<\/html>)/i);
  return m ? m[1].trim() : null;
}

const messages = buildInitialMessages();

async function turn() {
  const body = { model, messages, stream: true };
  if (!noTools) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  if (maxTokens) body.max_tokens = maxTokens;
  if (temperature != null && !Number.isNaN(temperature)) body.temperature = temperature;
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;

  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 500)}`);
  }

  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  const calls = [];

  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      const d = j.choices?.[0]?.delta;
      if (!d) continue;
      if (d.content) content += d.content;
      for (const tc of d.tool_calls || []) {
        const idx = tc.index ?? 0;
        const c = (calls[idx] ||= { id: tc.id || `call_${idx}_${Date.now()}`, name: '', args: '' });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.name += tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
  }

  const validCalls = calls.filter((c) => c && c.name);
  const assistantMsg = { role: 'assistant', content: content || null };
  if (validCalls.length) {
    assistantMsg.tool_calls = validCalls.map((c) => ({
      id: c.id,
      type: 'function',
      function: { name: c.name, arguments: c.args || '{}' },
    }));
  }
  messages.push(assistantMsg);

  if (!validCalls.length) {
    // Fallback: if the model emitted HTML directly instead of calling write(), save it.
    if (world) {
      const target = safePath(`${world}/index.html`);
      if (!fs.existsSync(target)) {
        const html = extractHtml(content);
        if (html) {
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, html);
          console.log(`extracted ${world}/index.html (${html.length} bytes)`);
        }
      }
    }
    return false;
  }

  const pendingImages = [];
  for (const c of validCalls) {
    let result = 'ok';
    try {
      const a = JSON.parse(c.args || '{}');
      if (c.name === 'read') {
        const f = safePath(a.path);
        const ext = path.extname(f).toLowerCase();
        if (IMG_MIME[ext]) {
          if (visionEnabled) {
            const b64 = fs.readFileSync(f).toString('base64');
            pendingImages.push({ rel: a.path, mime: IMG_MIME[ext], b64 });
            result = `loaded image ${a.path} (attached in the following user message)`;
            console.log(`read image ${a.path} (${Math.round(b64.length * 0.75)} bytes)`);
          } else {
            result = `image ${a.path} skipped (vision toggle is OFF in voxel-race)`;
            console.log(`read image ${a.path} skipped (vision OFF)`);
          }
        } else {
          result = fs.readFileSync(f, 'utf8');
          console.log(`read ${a.path} (${result.length} bytes)`);
        }
      } else if (c.name === 'write') {
        const f = safePath(a.path);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, a.content ?? '');
        result = `wrote ${(a.content ?? '').length} bytes to ${a.path}`;
        console.log(result);
      } else if (c.name === 'edit') {
        const f = safePath(a.path);
        const s = fs.readFileSync(f, 'utf8');
        if (!s.includes(a.old_text)) {
          result = 'error: old_text not found';
        } else {
          fs.writeFileSync(f, s.replace(a.old_text, a.new_text ?? ''));
          result = `edited ${a.path}`;
        }
        console.log(result);
      } else if (c.name === 'list') {
        const f = safePath(a.path || '.');
        result = fs.readdirSync(f).join('\n');
        console.log(`list ${a.path || '.'}`);
      } else {
        result = `error: unknown tool ${c.name}`;
      }
    } catch (e) {
      result = `error: ${e.message}`;
      console.log(`${c.name}: ${result}`);
    }
    messages.push({ role: 'tool', tool_call_id: c.id, content: result });
  }
  if (pendingImages.length) {
    const parts = [{ type: 'text', text: `Attached preview image(s): ${pendingImages.map((im) => im.rel).join(', ')}` }];
    for (const im of pendingImages) {
      parts.push({ type: 'image_url', image_url: { url: `data:${im.mime};base64,${im.b64}` } });
    }
    messages.push({ role: 'user', content: parts });
  }
  return true;
}

for (let t = 0; t < maxTurns; t++) {
  const cont = await turn();
  if (!cont) break;
}
console.log('done');
