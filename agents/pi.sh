#!/usr/bin/env bash
# Run pi for one lane against that lane's metering-proxy URL. Uses a throwaway
# agent dir per lane (next to the lane checkout) so your own ~/.pi config is untouched.
# Optional env: RACE_API (openai-completions | openai-responses | anthropic-messages),
# RACE_REASONING (true|false), RACE_CONTEXT, RACE_MAX_TOKENS, RACE_THINKING (pi --thinking level).
set -euo pipefail
dir="$(dirname "$RACE_DIR")/.pi-agent-lane-$RACE_LANE"
mkdir -p "$dir"
api="${RACE_API:-openai-completions}"
base="$RACE_OPENAI_BASE_URL"; [ "$api" = "anthropic-messages" ] && base="$RACE_BASE_URL"
cat > "$dir/models.json" <<JSON
{ "providers": { "race": {
  "name": "race", "baseUrl": "$base", "api": "$api", "apiKey": "$RACE_API_KEY",
  "models": [ { "id": "$RACE_MODEL", "reasoning": ${RACE_REASONING:-true},
                "contextWindow": ${RACE_CONTEXT:-131072}, "maxTokens": ${RACE_MAX_TOKENS:-32768} } ] } } }
JSON
extra=(); [ -n "${RACE_THINKING:-}" ] && extra=(--thinking "$RACE_THINKING")
exec pi --agent-dir "$dir" --session-dir "$dir/sessions" -p --provider race --model "$RACE_MODEL" "${extra[@]}" "$RACE_PROMPT"
