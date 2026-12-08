// Model-aware thinking-level & vision capability detection + wire-format mapping.
// Ensures Voxel Race only exposes thinking levels compatible with the served model
// and rewrites API payloads into the exact wire format each model/server accepts
// (never sending invalid effort strings that trip strict Jinja templates like Qwen3.8 or Harmony).

export const LEVEL_LABELS = {
  default: 'AUTO',
  off: 'OFF',
  on: 'ON',
  minimal: 'MIN',
  low: 'LOW',
  medium: 'MED',
  high: 'HIGH',
  xhigh: 'XHIGH',
  max: 'MAX',
};

// Built-in model capability profiles.
// - levels: ordered list shown in the UI selector ('default' leaves the model/server default untouched)
// - wire: how to encode the selected level on OpenAI-compatible /chat/completions
// - piFormat: pi models.json compat.thinkingFormat hint
// - piLevelMap: optional pi models.json thinkingLevelMap (enables xhigh/max cleanly in pi)
export const PROFILES = {
  qwen4: {
    family: 'qwen4',
    name: 'Qwen4',
    levels: ['default', 'off', 'low', 'high', 'xhigh'],
    wire: 'qwen4',
    piFormat: 'openai',
    piLevelMap: { off: 'none', minimal: null, low: 'low', medium: null, high: 'high', xhigh: 'xhigh', max: null },
    visionDefault: true,
  },
  qwen38: {
    family: 'qwen38',
    name: 'Qwen3.8',
    levels: ['default', 'off', 'low', 'medium', 'xhigh'],
    wire: 'qwen38',
    piFormat: 'openai',
    piLevelMap: { off: 'none', minimal: null, low: 'low', medium: 'medium', high: null, xhigh: 'xhigh', max: null },
    visionDefault: null,
  },
  inkling: {
    family: 'inkling',
    name: 'Inkling / Tess-4.5',
    levels: ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    wire: 'effort_none',
    piFormat: 'openai',
    piLevelMap: { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: null },
    visionDefault: null,
  },
  binary: {
    family: 'binary',
    name: 'Binary Thinking',
    levels: ['default', 'off', 'on'],
    wire: 'enable_thinking',
    piFormat: 'qwen-chat-template',
    piLevelMap: null,
    visionDefault: null,
  },
  harmony: {
    family: 'harmony',
    name: 'GPT-OSS / Harmony',
    levels: ['default', 'low', 'medium', 'high'],
    wire: 'effort_only',
    piFormat: 'openai',
    piLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
    visionDefault: false,
  },
  anthropic: {
    family: 'anthropic',
    name: 'Anthropic',
    levels: ['default', 'off', 'low', 'medium', 'high', 'max'],
    wire: 'anthropic',
    piFormat: null,
    piLevelMap: { off: 'off', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: 'max' },
    visionDefault: true,
  },
  openai: {
    family: 'openai',
    name: 'OpenAI Reasoning',
    levels: ['default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
    wire: 'effort_none',
    piFormat: 'openai',
    piLevelMap: { off: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: null },
    visionDefault: true,
  },
  generic: {
    family: 'generic',
    name: 'Generic Reasoning',
    levels: ['default', 'off', 'low', 'medium', 'high'],
    wire: 'effort_none',
    piFormat: 'openai',
    piLevelMap: { off: 'none', minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: null, max: null },
    visionDefault: null,
  },
  none: {
    family: 'none',
    name: 'Non-Reasoning',
    levels: ['off'],
    wire: 'none',
    piFormat: null,
    piLevelMap: null,
    visionDefault: null,
  },
};

const ALIASES = {
  auto: 'default',
  '': 'default',
  none: 'off',
  false: 'off',
  disabled: 'off',
  '0': 'off',
  true: 'on',
  enabled: 'on',
  '1': 'on',
  min: 'minimal',
  med: 'medium',
  ultra: 'xhigh',
};

export function normalizeLevel(raw, allowedLevels) {
  const s = String(raw ?? 'default').trim().toLowerCase();
  const mapped = ALIASES[s] ?? s;
  if (!allowedLevels || !allowedLevels.length) return mapped;
  if (allowedLevels.includes(mapped)) return mapped;
  // Graceful nearest-level fallback when switching configs or passing generic CLI flags
  const fallbacks = {
    off: ['off', 'minimal', 'low', 'default'],
    on: ['high', 'medium', 'xhigh', 'low', 'default'],
    minimal: ['minimal', 'low', 'off', 'default'],
    low: ['low', 'minimal', 'on', 'default'],
    medium: ['medium', 'high', 'low', 'on', 'default'],
    high: ['high', 'xhigh', 'medium', 'on', 'default'],
    xhigh: ['xhigh', 'max', 'high', 'on', 'default'],
    max: ['max', 'xhigh', 'high', 'on', 'default'],
    default: ['default', ...allowedLevels],
  };
  for (const cand of fallbacks[mapped] || ['default']) {
    if (allowedLevels.includes(cand)) return cand;
  }
  return allowedLevels[0];
}

// Map a selected UI level to a valid `pi --thinking <level>` argument (or '' for default).
export function toPiThinkingArg(level, caps) {
  if (!level || level === 'default') return '';
  if (level === 'on') return 'high';
  if (level === 'off') return 'off';
  // pi accepts: off, minimal, low, medium, high, xhigh, max
  if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(level)) return level;
  return caps?.family === 'binary' ? 'high' : 'medium';
}

// Inspect a Jinja chat template string (e.g., from llama.cpp /props) to deduce exact thinking levels.
function inferFromChatTemplate(ct) {
  if (!ct || typeof ct !== 'string') return null;
  if (/Unexpected reasoning effort.*xhigh.*medium.*low/i.test(ct)) return 'qwen38';
  if (/effort_map\s*=\s*\{[^}]*"minimal"[^}]*"xhigh"/i.test(ct)) return 'inkling';
  if (/reasoning_effort/.test(ct)) {
    const levels = ['default'];
    if (/enable_thinking|["']none["']|["']off["']/.test(ct)) levels.push('off');
    for (const k of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
      if (new RegExp(`['"]${k}['"]`).test(ct)) levels.push(k);
    }
    if (levels.length >= 3) {
      return {
        ...PROFILES.generic,
        family: 'template',
        name: 'Template-Detected',
        levels,
        wire: /enable_thinking/.test(ct) && !/["']none["']/.test(ct) ? 'qwen38' : 'effort_none',
      };
    }
  }
  if (/enable_thinking/.test(ct)) return 'binary';
  return null;
}

function inferFamilyFromHints(hints, serverInfo) {
  if (hints.explicitFamily && PROFILES[hints.explicitFamily]) {
    return PROFILES[hints.explicitFamily];
  }

  // 1. Live server metadata (SGLang /get_model_info, llama.cpp /props, /v1/models)
  const rp = (serverInfo?.reasoning_parser || '').toLowerCase();
  const mt = (serverInfo?.model_type || '').toLowerCase();
  const arch = Array.isArray(serverInfo?.architectures) ? serverInfo.architectures.join(' ').toLowerCase() : '';
  const srvModel = [serverInfo?.model_path, serverInfo?.served_model_name, serverInfo?.model_id, mt, arch, rp].filter(Boolean).join(' ');

  if (rp === 'qwen4' || /qwen4/.test(mt) || /qwen4/.test(arch)) return PROFILES.qwen4;
  if (rp === 'gpt-oss' || /gpt[-_ ]?oss|harmony/i.test(srvModel)) return PROFILES.harmony;

  if (serverInfo?.chat_template) {
    const fromCt = inferFromChatTemplate(serverInfo.chat_template);
    if (typeof fromCt === 'string') return PROFILES[fromCt];
    if (fromCt) return fromCt;
  }

  // 2. Config / model / label hints
  const text = `${hints.label || ''} ${hints.model || ''} ${srvModel}`.toLowerCase();
  if (/qwen\s*[-_ ]?4\b/.test(text)) return PROFILES.qwen4;
  if (/qwen\s*[-_ ]?3\.8\b/.test(text)) return PROFILES.qwen38;
  if (/inkling|tess[-_ ]?4\.5/.test(text)) return PROFILES.inkling;
  if (/gpt[-_ ]?oss|harmony/.test(text)) return PROFILES.harmony;
  if (/claude/.test(text) || hints.api === 'anthropic-messages') return PROFILES.anthropic;
  if (/\b(gpt-5|o1|o3|o4-mini|codex)\b/.test(text) || /api\.openai\.com/.test(hints.upstream || '')) return PROFILES.openai;
  if (/qwen\s*[-_ ]?3(\.[0-7])?|ornith|laguna|raon|syzygy|lfm|deepseek[-_ ]?r1|tess[-_ ]?4\b/.test(text)) return PROFILES.binary;

  // 3. Explicit non-reasoning server or config
  if (hints.raceReasoning === 'false' && !rp) return PROFILES.none;
  if (serverInfo?.probed && serverInfo.has_reasoning_parser === false && hints.raceReasoning !== 'true') {
    return PROFILES.none;
  }

  return PROFILES.generic;
}

export function buildCapabilities(cfg, lanes, serverInfo = null) {
  const first = lanes[0] || {};
  const env = first.env || cfg.env || {};
  const hints = {
    explicitFamily: cfg.thinkingFamily || env.RACE_THINKING_FAMILY || null,
    label: first.label || cfg.label || '',
    model: first.model || cfg.model || '',
    upstream: first.upstream || cfg.upstream || '',
    api: env.RACE_API || '',
    raceReasoning: env.RACE_REASONING != null ? String(env.RACE_REASONING).toLowerCase() : null,
  };

  const base = inferFamilyFromHints(hints, serverInfo);
  let levels = Array.isArray(cfg.thinkingLevels) && cfg.thinkingLevels.length
    ? [...new Set(cfg.thinkingLevels.map((x) => normalizeLevel(x)))]
    : [...base.levels];
  if (!levels.length) levels = ['off'];

  // Determine vision support: explicit config > live server metadata > model family > null (unknown/optional)
  let visionSupported = null;
  if (typeof cfg.visionSupported === 'boolean') {
    visionSupported = cfg.visionSupported;
  } else if (typeof serverInfo?.has_image_understanding === 'boolean') {
    visionSupported = serverInfo.has_image_understanding;
  } else if (typeof serverInfo?.modalities_vision === 'boolean') {
    visionSupported = serverInfo.modalities_vision;
  } else if (base.visionDefault != null) {
    visionSupported = base.visionDefault;
  }

  return {
    family: base.family,
    familyName: base.name,
    levels,
    wire: cfg.thinkingWire || base.wire,
    piFormat: base.piFormat,
    piLevelMap: base.piLevelMap,
    visionSupported,
    serverDetected: !!serverInfo?.probed,
    serverEngine: serverInfo?.engine || null,
    serverModelType: serverInfo?.model_type || null,
    serverReasoningParser: serverInfo?.reasoning_parser || null,
  };
}

async function fetchJson(url, headers = {}, timeoutMs = 2000) {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) return null;
  return await r.json();
}

// Probe the live upstream (SGLang /get_model_info, llama.cpp /props, OpenAI /v1/models).
// Returns null if upstream is unreachable (e.g. sidecar still starting) or mock.
export async function probeUpstream(upstream, apiKey = '') {
  if (!upstream || upstream === 'mock') return null;
  const base = upstream.replace(/\/+$/, '');
  const headers = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
  const info = { probed: false };

  // 1. SGLang /get_model_info (richest metadata: model_type, reasoning_parser, has_image_understanding)
  try {
    const mi = await fetchJson(`${base}/get_model_info`, headers, 1800);
    if (mi && typeof mi === 'object' && ('model_type' in mi || 'served_model_name' in mi || 'model_path' in mi)) {
      info.probed = true;
      info.engine = 'sglang';
      info.model_type = mi.model_type || null;
      info.architectures = mi.architectures || null;
      info.model_path = mi.model_path || null;
      info.served_model_name = mi.served_model_name || null;
      info.reasoning_parser = mi.reasoning_parser || null;
      info.has_reasoning_parser = !!mi.reasoning_parser;
      if (typeof mi.has_image_understanding === 'boolean') {
        info.has_image_understanding = mi.has_image_understanding;
      }
      return info;
    }
  } catch {}

  // 2. llama.cpp /props (exposes chat_template & modalities.vision)
  try {
    const pr = await fetchJson(`${base}/props`, headers, 1500);
    if (pr && typeof pr === 'object' && (pr.chat_template || pr.modalities || pr.default_generation_settings)) {
      info.probed = true;
      info.engine = 'llamacpp';
      info.chat_template = pr.chat_template || null;
      info.model_path = pr.model_path || pr.model_alias || null;
      if (pr.modalities && typeof pr.modalities.vision === 'boolean') {
        info.modalities_vision = pr.modalities.vision;
      }
      return info;
    }
  } catch {}

  // 2.5 Ciru RCS /rcs/status (exposes family & supports_multimodal)
  try {
    const rcs = await fetchJson(`${base}/rcs/status`, headers, 1500);
    if (rcs && typeof rcs === 'object' && ('supports_multimodal' in rcs || 'family' in rcs || 'kv_pages_total' in rcs)) {
      info.probed = true;
      info.engine = 'ciru-rcs';
      info.model_id = rcs.model || null;
      info.model_type = rcs.family || null;
      if (typeof rcs.supports_multimodal === 'boolean') {
        info.has_image_understanding = rcs.supports_multimodal;
      }
      return info;
    }
  } catch {}

  // 3. Standard OpenAI /v1/models (vLLM, Loom, OpenAI, Ollama, etc.)
  try {
    const ms = await fetchJson(`${base}/v1/models`, headers, 1500);
    const first = Array.isArray(ms?.data) ? ms.data[0] : null;
    if (first) {
      info.probed = true;
      info.engine = first.owned_by || 'openai';
      info.model_id = first.id || first.root || null;
      if (typeof first.supports_multimodal === 'boolean') {
        info.has_image_understanding = first.supports_multimodal;
      } else if (typeof first.vision === 'boolean') {
        info.has_image_understanding = first.vision;
      }
      return info;
    }
  } catch {}

  return null;
}

// Rewrite an outbound API JSON payload in the metering proxy so every agent
// (pi, openai-agent, codex, claude) honors the active thinking level using the
// exact wire format compatible with the served model.
export function applyWireThinking(payload, rest, caps, thinkingLevel) {
  if (!payload || typeof payload !== 'object') return false;
  if (!thinkingLevel || thinkingLevel === 'default') return false;
  const wire = caps?.wire || 'effort_none';
  if (wire === 'none') return false;

  let changed = false;
  const isChat = /\/chat\/completions$/.test(rest);
  const isResponses = /\/responses$/.test(rest);
  const isAnthropic = /\/messages$/.test(rest);

  if (isChat) {
    if (wire === 'qwen4') {
      // Qwen4 SGLang rejects conflicting enable_thinking + reasoning_effort!
      // Cleanly normalize both top-level reasoning_effort and chat_template_kwargs.
      const ctk = { ...(payload.chat_template_kwargs || {}) };
      if (thinkingLevel === 'off') {
        payload.reasoning_effort = 'none';
        delete ctk.reasoning_effort;
        ctk.enable_thinking = false;
      } else {
        // Valid Qwen4 tiers: low, high, xhigh
        const eff = ['low', 'high', 'xhigh'].includes(thinkingLevel) ? thinkingLevel : (thinkingLevel === 'medium' ? 'high' : 'low');
        payload.reasoning_effort = eff;
        delete ctk.reasoning_effort;
        ctk.enable_thinking = true;
      }
      payload.chat_template_kwargs = ctk;
      delete payload.thinking;
      changed = true;
    } else if (wire === 'qwen38') {
      // Qwen3.8 Jinja template ONLY accepts ('xhigh', 'medium', 'low') when enable_thinking is true,
      // and crashes if reasoning_effort is anything else (including 'none' or 'high').
      const ctk = { ...(payload.chat_template_kwargs || {}) };
      if (thinkingLevel === 'off') {
        delete payload.reasoning_effort;
        delete ctk.reasoning_effort;
        ctk.enable_thinking = false;
      } else {
        const eff = ['low', 'medium', 'xhigh'].includes(thinkingLevel) ? thinkingLevel : (thinkingLevel === 'high' ? 'xhigh' : 'medium');
        payload.reasoning_effort = eff;
        ctk.enable_thinking = true;
        ctk.reasoning_effort = eff;
      }
      payload.chat_template_kwargs = ctk;
      changed = true;
    } else if (wire === 'enable_thinking') {
      // Binary thinking models (Qwen3.6, Ornith, Laguna, DeepSeek-R1, etc.): no reasoning_effort!
      const ctk = { ...(payload.chat_template_kwargs || {}) };
      delete payload.reasoning_effort;
      delete ctk.reasoning_effort;
      ctk.enable_thinking = thinkingLevel !== 'off';
      payload.chat_template_kwargs = ctk;
      changed = true;
    } else if (wire === 'effort_only') {
      // Harmony / GPT-OSS: never send 'none'/'off'
      if (thinkingLevel !== 'off') {
        payload.reasoning_effort = thinkingLevel;
        changed = true;
      }
    } else {
      // Inkling-2-Mini, Tess-4.5, OpenAI, generic reasoning
      payload.reasoning_effort = thinkingLevel === 'off' ? 'none' : (thinkingLevel === 'on' ? 'high' : thinkingLevel);
      if (payload.chat_template_kwargs && 'enable_thinking' in payload.chat_template_kwargs) {
        payload.chat_template_kwargs.enable_thinking = thinkingLevel !== 'off';
      }
      changed = true;
    }
  } else if (isResponses) {
    if (thinkingLevel === 'off') {
      payload.reasoning = { ...(payload.reasoning || {}), effort: 'none' };
    } else {
      payload.reasoning = { ...(payload.reasoning || {}), effort: thinkingLevel === 'on' ? 'high' : thinkingLevel };
    }
    changed = true;
  } else if (isAnthropic) {
    if (thinkingLevel === 'off') {
      payload.thinking = { type: 'disabled' };
    } else {
      const budgets = { minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: 32768, on: 16384 };
      payload.thinking = { type: 'enabled', budget_tokens: budgets[thinkingLevel] || 8192 };
    }
    changed = true;
  }

  return changed;
}

const MEDIA_PART_TYPES = new Set(['image_url', 'image', 'input_image', 'video_url', 'input_video']);
const isMediaPart = (p) => Boolean(p && typeof p === 'object' && MEDIA_PART_TYPES.has(p.type));

export function hasImageParts(payload) {
  if (!payload || typeof payload !== 'object') return false;
  for (const list of [payload.messages, payload.input]) {
    if (!Array.isArray(list)) continue;
    for (const msg of list) {
      if (Array.isArray(msg?.content) && msg.content.some(isMediaPart)) return true;
    }
  }
  return false;
}

// Strip image/media parts from messages if Vision is OFF or unsupported (defensive safety net).
export function stripImagesIfDisabled(payload, visionEnabled) {
  if (visionEnabled || !payload || typeof payload !== 'object') return false;
  let changed = false;
  for (const list of [payload.messages, payload.input]) {
    if (!Array.isArray(list)) continue;
    for (const msg of list) {
      if (!Array.isArray(msg?.content)) continue;
      const before = msg.content.length;
      const filtered = msg.content.filter((p) => !isMediaPart(p));
      if (filtered.length !== before) {
        msg.content = filtered.length ? filtered : [{ type: 'text', text: '[image omitted: vision disabled or unsupported by this model]' }];
        changed = true;
      }
    }
  }
  return changed;
}

// Keep only the most recent `maxImages` image parts across a multi-turn
// conversation so long vision-assisted iterations don't exceed server HTTP body
// or images-per-conversation limits (e.g. Loom's 4-image / 8 MiB defaults).
export function pruneOldImages(payload, maxImages = 4) {
  if (!maxImages || maxImages < 1 || !payload || typeof payload !== 'object' || !Array.isArray(payload.messages)) return false;
  const refs = [];
  for (let mi = 0; mi < payload.messages.length; mi++) {
    const c = payload.messages[mi]?.content;
    if (!Array.isArray(c)) continue;
    for (let pi = 0; pi < c.length; pi++) {
      if (isMediaPart(c[pi])) refs.push([mi, pi]);
    }
  }
  if (refs.length <= maxImages) return false;
  const dropCount = refs.length - maxImages;
  for (let k = 0; k < dropCount; k++) {
    const [mi, pi] = refs[k];
    payload.messages[mi].content[pi] = { type: 'text', text: '[earlier screenshot omitted]' };
  }
  return true;
}
