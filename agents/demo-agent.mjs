#!/usr/bin/env node
// Minimal tool-calling agent used for demo mode (and as a smoke test of any
// OpenAI-compatible endpoint behind the race proxy). Tools: write, edit.
import fs from 'node:fs';
import path from 'node:path';

const base = process.env.RACE_OPENAI_BASE_URL;
const model = process.env.RACE_MODEL || 'demo';
const messages = [{ role: 'user', content: process.env.RACE_PROMPT || 'Build the world.' }];
const tools = [
  { type: 'function', function: { name: 'write', description: 'Write a file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'edit', description: 'Replace text in a file', parameters: { type: 'object', properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } }, required: ['path', 'old_text', 'new_text'] } } },
];

async function turn() {
  const r = await fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.RACE_API_KEY}` },
    body: JSON.stringify({ model, messages, tools, stream: true }),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${await r.text()}`);
  const dec = new TextDecoder(); let buf = '', content = '';
  const calls = [];
  for await (const chunk of r.body) {
    buf += dec.decode(chunk, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line.startsWith('data:') || line === 'data: [DONE]') continue;
      const d = JSON.parse(line.slice(5)).choices?.[0]?.delta; if (!d) continue;
      if (d.content) content += d.content;
      for (const tc of d.tool_calls || []) {
        const c = (calls[tc.index] ||= { id: tc.id, name: '', args: '' });
        if (tc.function?.name) c.name = tc.function.name;
        if (tc.function?.arguments) c.args += tc.function.arguments;
      }
    }
  }
  messages.push({ role: 'assistant', content, tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args } })) });
  for (const c of calls) {
    const a = JSON.parse(c.args);
    const f = path.resolve(process.cwd(), a.path);
    let result = 'ok';
    if (c.name === 'write') { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, a.content); result = `wrote ${a.content.length} bytes`; }
    else if (c.name === 'edit') { const s = fs.readFileSync(f, 'utf8'); if (!s.includes(a.old_text)) result = 'old_text not found'; else fs.writeFileSync(f, s.replace(a.old_text, a.new_text)); }
    messages.push({ role: 'tool', tool_call_id: c.id, content: result });
    console.log(`${c.name} ${a.path}: ${result}`);
  }
  return calls.length > 0;
}

while (await turn()) {}
console.log('done');
