#!/usr/bin/env bash
# Run Codex CLI for one lane through the lane's proxy URL (custom model provider).
# RACE_WIRE_API defaults to "responses".
set -euo pipefail
extra=()
if [ -n "${RACE_THINKING:-}" ] && [ "${RACE_THINKING:-}" != "off" ]; then
  extra+=(-c "model_reasoning_effort=\"$RACE_THINKING\"")
fi
exec codex exec --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox \
  -c model_provider=race \
  -c 'model_providers.race.name="race"' \
  -c "model_providers.race.base_url=\"$RACE_OPENAI_BASE_URL\"" \
  -c "model_providers.race.wire_api=\"${RACE_WIRE_API:-responses}\"" \
  -c 'model_providers.race.env_key="RACE_API_KEY"' \
  "${extra[@]}" \
  -m "$RACE_MODEL" "$RACE_PROMPT"
