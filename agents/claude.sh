#!/usr/bin/env bash
# Run Claude Code for one lane through the lane's proxy (Anthropic Messages API).
# Point "upstream" at an Anthropic-compatible server (or https://api.anthropic.com
# with "apiKey": "$ANTHROPIC_API_KEY" in race.config.json). Untested against a live endpoint.
set -euo pipefail
export ANTHROPIC_BASE_URL="$RACE_BASE_URL" ANTHROPIC_API_KEY="$RACE_API_KEY"
exec claude -p --dangerously-skip-permissions --model "$RACE_MODEL" "$RACE_PROMPT"
