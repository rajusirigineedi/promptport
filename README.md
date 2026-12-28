# PromptPort

PromptPort provides a local, OpenAI-compatible API for Codex CLI, Claude Code, Gemini CLI, Cursor Agent and GitHub Copilot CLI. It uses your existing CLI sign-ins.

![Your local dev app sends a prompt to PromptPort, which runs the selected CLI and returns JSON or a stream of text.](docs/request-flow.svg)

## Installation

You’ll need macOS or Linux, Node.js 22.14 or newer, npm and [one signed-in CLI](docs/reference.md#sign-in) on your PATH.

```sh
npm install -g promptport
```

## Local backends

Start PromptPort from any directory. If your backend runs on the same computer, you can connect directly without ngrok.

```sh
promptport start
```

On first startup, PromptPort creates your local API key in `~/.promptport/bridge.key` by default. Leave the server running and read the key from a second terminal.

```sh
promptport token
```

On macOS, use `promptport token | pbcopy` to copy the key without displaying it.

| OpenAI client setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | The value returned by `promptport token` |
| Model | `codex`, `claude`, `gemini`, `cursor` or `copilot`, matching the CLI you signed into |

Try a [streaming request with curl or Postman](docs/reference.md#curl-and-postman). Keep the key on your backend.

> **Missing local token?** Run `promptport start` once before reading the key. If you already started the server with the repo’s npm scripts, it uses `.local/bridge.key` instead. From the repo root, run `PROMPTPORT_HOME="$PWD/.local" promptport token` to read that key. [Reuse your key and history with the installed CLI](docs/reference.md#switch-from-source-to-the-installed-cli).

For background use, start with `promptport up`, check with `promptport status` and stop with `promptport stop`. Run `promptport history` to inspect timings and token usage. Recording is off by default.

## Hosted backends

A hosted backend’s `localhost` points to that server. For a short test, [set up ngrok](https://ngrok.com/docs/start) and run this command on your computer. It works independently of `promptport start`.

```sh
promptport share --model claude
```

Enter the printed HTTPS URL ending in `/v1`, the **temporary key** from the one-time local link and the selected model in your hosted app. Keep the key from `promptport token` local. Each share allows 12 generation requests over 30 minutes. Press Ctrl+C to end it early. [Other tunnels and limits](docs/reference.md#hosted-apps)

Prompts and [tool results](docs/reference.md#function-calls) go to the selected provider. Your plan’s limits and charges apply.

[Python](examples/rag.py) · [Node.js](examples/stream.mjs) · [API reference](docs/reference.md) · [History](docs/history.md) · [Run from source](docs/reference.md#run-from-source) · [Add a CLI](docs/extending.md) · [MIT License](LICENSE)
