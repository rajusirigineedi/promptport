# PromptPort

Use the Codex, Claude Code or Gemini CLI you’ve already signed into as the AI backend for your dev app.

I built PromptPort to try out chatbots with my existing accounts before setting up API billing. My app sends an OpenAI-compatible request, the `model` field picks a CLI, and the answer streams back into the chat window.

![Your local dev app sends a prompt to PromptPort, which runs Codex CLI, Claude Code CLI or Gemini CLI and returns JSON or a stream of text.](docs/request-flow.svg)

## Install from this repo

You’ll need macOS or Linux, Node.js 22.14 or newer, npm and [one signed-in CLI](docs/reference.md#sign-in) on your PATH. Until the npm release, build and install the package from the repo root.

```sh
npm ci --ignore-scripts
npm pack
npm install -g ./promptport-1.0.0.tgz
```

## My backend runs on this computer

```sh
promptport start
```

Keep that terminal open. Set these values in your backend’s OpenAI client.

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | Run `promptport token` in another terminal. On macOS, use `promptport token \| pbcopy` to copy it. |
| Model | `codex`, `claude` or `gemini` |

For background use, run `promptport up` and `promptport stop`. Run `promptport history` to inspect timings and token usage. Recording starts off.

## My backend runs on a hosted server

A hosted backend’s `localhost` points to that server. For a short test, [set up ngrok](https://ngrok.com/docs/start) and run one command.

```sh
promptport share --model claude
```

Use the printed HTTPS URL including `/v1`, the key from the one-time local link, and `claude` in your hosted app. This works on its own. Each share allows 12 generation requests over 30 minutes. Press Ctrl+C to end it early. [Other tunnels and limits](docs/reference.md#hosted-apps)

Keep your local token private. Prompts and [tool results](docs/reference.md#function-calls) go to the selected provider. Your plan’s limits and charges apply.

[Run from source](docs/reference.md#run-from-source) · [Python](examples/rag.py) · [Node.js](examples/stream.mjs) · [curl and Postman](docs/reference.md#curl-and-postman) · [API reference](docs/reference.md) · [History](docs/history.md) · [Add a CLI](docs/extending.md) · [MIT License](LICENSE)
