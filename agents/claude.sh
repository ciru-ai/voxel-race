#!/usr/bin/env bash
# Run Claude Code for one lane through the lane's proxy (Anthropic Messages API).
# Point "upstream" at an Anthropic-compatible server (or https://api.anthropic.com
# with "apiKey": "$ANTHROPIC_API_KEY" in race.config.json).
set -euo pipefail
export ANTHROPIC_BASE_URL="$RACE_BASE_URL" ANTHROPIC_API_KEY="$RACE_API_KEY"
extra=()
case "${RACE_THINKING:-}" in
  low|medium|high|max) extra+=(--effort "$RACE_THINKING") ;;
  minimal) extra+=(--effort low) ;;
  xhigh) extra+=(--effort max) ;;
esac
exec claude -p --dangerously-skip-permissions "${extra[@]}" --model "$RACE_MODEL" "$RACE_PROMPT"
