#!/usr/bin/env bash
# Run pi for one lane against that lane's metering-proxy URL. Uses a throwaway
# agent dir per lane (next to the lane checkout) so your own ~/.pi config is untouched.
# Optional env: RACE_API (openai-completions | openai-responses | anthropic-messages),
# RACE_REASONING (true|false), RACE_CONTEXT, RACE_MAX_TOKENS, RACE_THINKING (pi --thinking level),
# RACE_THINKING_LEVEL, RACE_THINKING_FORMAT, RACE_THINKING_LEVEL_MAP, RACE_VISION (true|false).
set -euo pipefail
dir="$(dirname "$RACE_DIR")/.pi-agent-lane-$RACE_LANE"
mkdir -p "$dir"
api="${RACE_API:-openai-completions}"
base="$RACE_OPENAI_BASE_URL"; [ "$api" = "anthropic-messages" ] && base="$RACE_BASE_URL"

node - "$dir/models.json" "$base" "$api" <<'NODE'
const fs = require('node:fs');
const [outPath, baseUrl, api] = process.argv.slice(2);
const vision = String(process.env.RACE_VISION || 'false').toLowerCase() === 'true';
const reasoning = String(process.env.RACE_REASONING ?? 'true').toLowerCase() !== 'false';
const explicitThinking = Boolean(process.env.RACE_THINKING_LEVEL && process.env.RACE_THINKING_LEVEL !== 'default');
const model = {
  id: process.env.RACE_MODEL || 'main',
  reasoning,
  input: vision ? ['text', 'image'] : ['text'],
  contextWindow: Number(process.env.RACE_CONTEXT || 131072),
  maxTokens: Number(process.env.RACE_MAX_TOKENS || 32768),
};
if (explicitThinking && process.env.RACE_THINKING_LEVEL_MAP) {
  try {
    const m = JSON.parse(process.env.RACE_THINKING_LEVEL_MAP);
    if (m && typeof m === 'object') model.thinkingLevelMap = m;
  } catch {}
}
if (explicitThinking && api === 'openai-completions' && reasoning) {
  const compat = { supportsReasoningEffort: true };
  if (process.env.RACE_THINKING_FORMAT) compat.thinkingFormat = process.env.RACE_THINKING_FORMAT;
  model.compat = compat;
}
const cfg = {
  providers: {
    race: {
      name: 'race',
      baseUrl,
      api,
      apiKey: process.env.RACE_API_KEY || 'race',
      models: [model],
    },
  },
};
fs.writeFileSync(outPath, JSON.stringify(cfg, null, 2) + '\n');
NODE

# Local servers (Loom, RCS) send a tool call's arguments only once the call is complete,
# so writing a large index.html can stream nothing for 5+ minutes at 8-lane speeds. pi's
# default 5-minute idle timeout (httpIdleTimeoutMs) then aborts the turn and retries it
# from scratch. Allow up to an hour of silence per request.
cat > "$dir/settings.json" <<'JSON'
{
  "httpIdleTimeoutMs": 3600000
}
JSON

extra=()
if [ -n "${RACE_THINKING:-}" ]; then
  extra+=(--thinking "$RACE_THINKING")
fi
if [ -f "$RACE_DIR/AGENTS.md" ]; then
  extra+=(--no-context-files --append-system-prompt "$RACE_DIR/AGENTS.md")
fi
exec pi --agent-dir "$dir" --session-dir "$dir/sessions" -p --provider race --model "$RACE_MODEL" "${extra[@]}" "$RACE_PROMPT"
