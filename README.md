# PromptPort

Use Codex, Claude Code or Gemini CLI as the text backend for your local app.

I built PromptPort so I could test a chatbot with the accounts I already use in my terminal. I wanted to see a real answer stream into my chat window before setting up separate API billing.

![Your local dev app sends a prompt to PromptPort, which runs Codex CLI, Claude Code CLI or Gemini CLI and returns JSON or a stream of text.](docs/request-flow.svg)

Your app makes an OpenAI-compatible request to `http://127.0.0.1:8787/v1`. The `model` field picks one CLI. PromptPort starts it, passes in the conversation and forwards the reply as it arrives.

## Try it

You'll need macOS or Linux, Node.js 22.14 or newer, npm and [one signed-in CLI](docs/reference.md#sign-in).

```sh
npm ci --ignore-scripts
npm run doctor
npm run up
node examples/stream.mjs codex
```

Use `claude` or `gemini` in the last command if that's the CLI you have. You can ignore login errors for the others. The example prints the reply and how long it took to get the first words.

## Connect your app

Set these values in your backend's OpenAI SDK.

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | The local token PromptPort creates in `.local/bridge.key`, without the trailing newline |
| Model | `codex`, `claude` or `gemini` |

Keep the token private. The bridge runs locally, but the CLI sends your prompt to its provider. Your plan's limits and charges still apply.

Run `npm run history` to inspect timings and token usage. Recording is off by default. Run `npm stop` to shut down the bridge.

[Python](examples/rag.py) · [Node.js](examples/stream.mjs) · [curl and Postman](docs/reference.md#curl-and-postman) · [API reference](docs/reference.md) · [History](docs/history.md) · [Add a CLI](docs/extending.md) · [MIT License](LICENSE)
