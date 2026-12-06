# Voxel Race

A live visual speedrun harness for the [8-World Voxel Benchmark](https://github.com/ivanfioravanti/8-world-voxel-benchmark): eight parallel agents, one per world, all building at the same time on one screen.

- **Top bar:** aggregate tok/s gauge (stacked by lane, with a peak marker), peak tok/s, total output tokens, worlds finished, and a race clock that stops when the last agent finishes — plus a stacked tok/s-over-time strip with hover breakdown.
- **8 live panels:** per-lane tok/s, tokens generated, average and peak decode speed, sparkline, and individual timer. Code streams live into each panel; as soon as `<world>/index.html` lands, the 3D scene renders live in the panel.
- **Finish & Contact Sheet:** gold/silver/bronze medals, results leaderboard (`L`), and an automatic **2560×1440 4×2 Contact Sheet PNG** (`C`) matching the original benchmark format (with HUD-free renders, scraped voxel counts, rank badges, tokens, and build times).
- **Zero-dependency OpenAI-compatible agent:** works out of the box with **any** OpenAI-compatible `/v1/chat/completions` endpoint (vLLM, SGLang, llama.cpp, Ollama, LM Studio, MLX, OpenAI, OpenRouter, Together, Fireworks, etc.), plus wrappers for `pi`, `codex`, and `claude`.

## Quick Start

Requires **Node.js 18+** (and optional `playwright` + Chromium for `contact-sheet.png` rendering).

```bash
# 1. Built-in demo (mock model, no GPU, ~1 min)
./race

# 2. Local vLLM / SGLang / llama.cpp / MLX / LM Studio server
./race --upstream http://localhost:8000/v1 --model my-model

# 3. Ollama
./race --upstream http://localhost:11434/v1 --model qwen2.5-coder:32b

# 4. Hosted OpenAI-compatible API (OpenAI, OpenRouter, Together, etc.)
OPENAI_API_KEY=sk-... ./race --upstream https://api.openai.com/v1 --model gpt-4.1

# 5. Model without tool-calling support (extracts ```html``` block automatically)
./race --upstream http://localhost:8000/v1 --model my-model --no-tools
```

The dashboard opens at `http://127.0.0.1:7090`.

### Controls
- **`Space`** — start the 3-2-1-GO countdown (or pass `--go` on the CLI to auto-start)
- **`R`** — reset
- **`L`** — toggle the results leaderboard
- **`C`** — view / download / regenerate the **2560×1440 4×2 `contact-sheet.png`**
- **`1`–`8`** — manually toggle a lane done/undone
- **`T`** — cycle the model-compatible thinking level (when idle/finished)
- **`V`** — toggle optional image / `preview.png` vision inspection ON/OFF (when idle/finished)
- **`H`** — hide/show controls (or append `?rec` to the URL for clean screen recording)

The layout is designed for 1920×1080 recording and scales to other resolutions.

## CLI Options

| Flag | Description |
|---|---|
| `--upstream URL` | OpenAI-compatible server root (with or without `/v1`). Defaults to `agents/openai-agent.mjs`. |
| `--model ID` | Model ID sent in `chat/completions` requests |
| `--api-key KEY` | API key or `$ENV_VAR` name (auto-reads `$OPENAI_API_KEY` when set) |
| `--label TEXT` | Display name shown in the dashboard header and contact sheet |
| `--command CMD` | Custom agent command per lane (overrides the built-in `openai-agent.mjs`) |
| `--no-tools` | Disable tool calling and extract a fenced HTML document from the model's text response |
| `--port PORT` | Dashboard port (default `7090`) |
| `--host HOST` | Bind address (default `127.0.0.1`) |
| `--thinking LVL` | Initial thinking level (`default`/`auto`, `off`, `on`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` — auto-clamped to levels supported by the model) |
| `--vision` / `--no-vision` | Enable or disable optional image / `preview.png` vision inspection (default: off) |
| `--go` | Start the countdown automatically on launch |

## How Metering Works

Every agent talks to its model through the harness proxy (`http://127.0.0.1:7090/lane/N/v1`), which forwards to `upstream` and measures tokens directly from the live stream:

| API | What's counted |
|---|---|
| OpenAI Chat Completions (vLLM, SGLang, llama.cpp, Ollama, OpenAI…) | `reasoning_content` / `content` / tool-call argument deltas; `stream_options.include_usage` is enabled automatically for exact `completion_tokens` |
| OpenAI Responses (Codex) | text / reasoning / function-call-argument deltas + `response.completed` usage |
| Anthropic Messages (Claude Code) | text / thinking / `input_json` deltas + `message_delta` usage |

**Server-side counter cross-check.** When `upstream` exposes Prometheus metrics (`vllm:generation_tokens_total`, `sglang:generation_tokens_total`, or `llamacpp:tokens_predicted_total` at `<upstream>/metrics`), the gauge tracks the server's true generation rate and splits it across active lanes weighted by recent stream share. Set `"metricsUrl": false` in a config file to disable.

## Config Files & Multi-Model Races

Copy [configs/openai.example.json](configs/openai.example.json) to `configs/my-run.local.json` and run `./race my-run.local`.

| Key | Meaning |
|---|---|
| `upstream` | Model server root (`"mock"` for built-in demo) |
| `apiKey` | API key or `"$ENV_NAME"` |
| `model` | Model ID (`RACE_MODEL`) |
| `label` | Display label for the dashboard & contact sheet |
| `command` | Per-lane agent command run via `bash -c` in that lane's benchmark checkout |
| `env` | Extra environment variables (`RACE_MAX_TOKENS`, `RACE_TEMPERATURE`, `RACE_REASONING_EFFORT`, `RACE_NO_TOOLS`, etc.) |
| `prompt` | Per-lane prompt template (`{world}`, `{name}`, `{lane}`, `{model}`) |
| `sidecar` | Optional helper process kept alive with the harness (e.g. an SSH tunnel) |
| `lanes[]` | Per-lane overrides (`upstream`, `model`, `label`, `command`, `apiKey`, `env`) — race 8 different models or 8 machines side by side |

### Built-in Agents (`agents/`)
- **`openai-agent.mjs`**: zero-dependency Node.js agent for any OpenAI-compatible endpoint (`read`, `write`, `edit`, `list` tools + automatic HTML block extraction fallback).
- **`pi.sh`**: runs [`pi`](https://github.com/badlogic/pi-mono) in an isolated per-lane agent dir.
- **`codex.sh` / `claude.sh`**: starter wrappers for Codex CLI and Claude Code.
- **`demo-agent.mjs`**: minimal agent for mock demo mode.

## Contact Sheet (`contact-sheet.png`)

When all 8 worlds finish (or whenever you press **`C`**), `lib/contact-sheet.mjs` captures HUD-free 16:9 screenshots of all 8 worlds via Playwright and composites a **2560×1440 4×2 `contact-sheet.png`** into `runs/<id>/contact-sheet.png`.

To install Playwright if you don't already have it:

```bash
npm i -g playwright && playwright install chromium
```

## License

MIT
