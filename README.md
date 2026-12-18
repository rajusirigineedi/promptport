# PromptPort

PromptPort connects your local Python and Node.js apps to the Codex, Claude Code and Gemini CLIs. It listens on **`http://127.0.0.1:8787/v1`**. PromptPort accepts the text portions of OpenAI Chat Completions and Responses, launches one CLI per request, and returns the assistant's answer in the format your SDK expects.

To see a live answer, run `node examples/stream.mjs codex`. It prints the answer as it arrives, then reports the number of chunks, time to first text and total time. **It uses your plan allowance.** The included tests run offline.

## Start on macOS or Linux

Use Node.js 22.14 or later with npm. Start in the folder containing `package.json`. An existing installation can go straight to `npm run status`.

```sh
npm ci --ignore-scripts
npm run doctor
npm run up
node examples/chat.mjs codex
```

The server uses Node's built-in modules. The install adds the development tools, Node SDK example and an optional local Gemini CLI. If you already have your CLI on PATH, `npm start` and `npm test` work without installing packages.

`npm run doctor` checks executables and login modes without generating text. It exits with status 1 when any configured client needs attention. **You can still use the other clients.** Remove unused aliases from [bridge.json](bridge.json) to exclude those clients.

| Operation | Command |
| --- | --- |
| Start in the background | `npm run up` |
| Run in the foreground and see startup errors | `npm start` |
| Check the process from the same folder | `npm run status` |
| Stop and cancel outstanding jobs | `npm stop` |
| Browse local conversations and token usage | `npm run history` |
| Explore the viewer offline with sample chats | `npm run history -- demo` |
| Verify without a provider account | `npm test` |
| Type-check and run all tests after installation | `npm run check` |

Start one instance per port. To change ports, stop the old instance first and set `BRIDGE_PORT` in the shell you use for control commands and examples. No login item or system service is installed.

## Connect your app

| SDK setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | Trim the contents of `.local/bridge.key` created at startup |
| Model | `codex`, `claude`, `gemini` or another configured alias |
| Retries | Set to zero to prevent accidental repeat requests |
| Timeout | 130 seconds with the default 120-second job deadline |

The key authenticates your app to this process. The bridge never sends that key to a model provider. Keep the file private. From the bridge folder, set these variables in the shell where you run your app.

```sh
export BRIDGE_TOKEN="$(cat .local/bridge.key)"
export BRIDGE_URL="http://127.0.0.1:8787/v1"
```

### Stream a chat reply

Set `"stream": true` in your request. Omit it or use `false` to get a single JSON response. Both endpoints send server-sent events (SSE). The first text can take several seconds while the CLI starts and the model processes the prompt.

**Postman** — Import [the streaming collection](examples/PromptPort.postman_collection.json). Set `bridge_token` to your existing token in a private local environment. Both requests use the `model` collection variable, which defaults to `codex`. The collection contains no credentials.

In a terminal, run this from the project folder while PromptPort is running. The `-N` switch disables curl's output buffering.

```sh
curl -N http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer ${BRIDGE_TOKEN:-$(cat .local/bridge.key)}" \
  -H "Content-Type: application/json" \
  -H "Accept: text/event-stream" \
  -d '{
    "model": "codex",
    "stream": true,
    "messages": [{"role": "user", "content": "Explain RAG in eight numbered steps."}]
  }'
```

- [Chat Completions in Node.js](examples/stream.mjs) appends `choices[0]?.delta.content` as it arrives. The optional usage chunk has an empty `choices` array.
- [Responses in Python](examples/stream.py) prints each `response.output_text.delta` with `flush=True`. The final response contains the complete message. Avoid printing it twice.
- Consume the iterator in your backend and flush each piece to your UI. Reading the entire HTTP response with `response.text()` delays rendering until the stream ends. Close the client stream to cancel a running request.
- Text deltas can contain a word fragment or several words. PromptPort passes through visible text as the CLI emits it. Validated `json_object` output stays buffered until the entire object passes validation.

### Python

Install the OpenAI Python SDK in your app's environment. [The RAG example](examples/rag.py) reads the local token automatically and uses the Responses endpoint. This minimal Chat Completions call uses the environment variables above.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["BRIDGE_URL"],
    api_key=os.environ["BRIDGE_TOKEN"],
    max_retries=0,
    timeout=130.0,
)
answer = client.chat.completions.create(
    model="codex",
    messages=[{"role": "user", "content": "Suggest a name for my library bot."}],
)
print(answer.choices[0].message.content)
```

### Node.js

Use the OpenAI Node SDK in your application. The [streaming example](examples/stream.mjs) also handles token usage. [The fetch example](examples/chat.mjs) needs no dependencies.

```js
import OpenAI from "openai";

if (!process.env.BRIDGE_URL || !process.env.BRIDGE_TOKEN) {
  throw new Error("Set BRIDGE_URL and BRIDGE_TOKEN first.");
}
const client = new OpenAI({
  baseURL: process.env.BRIDGE_URL,
  apiKey: process.env.BRIDGE_TOKEN,
  maxRetries: 0,
  timeout: 130000,
});
const result = await client.responses.create({
  model: "codex",
  input: "Give one tip for evaluating a chatbot.",
  store: false,
});
console.log(result.output_text);
```

For a RAG bot, keep retrieval and embedding generation in your app. Supply the relevant excerpts with the question. The CLI sends those excerpts to the selected cloud provider. Use material you are allowed to share. Send previous turns with each request.

## Local conversation history

History is **off by default**. Run `npm run history` in the project folder, press **c**, then **m** for timing and token usage or **f** to save conversations as well. Changes take effect without restarting. Full mode saves messages and replies in plaintext on this device.

Use **↑ ↓** to browse, **Enter** to inspect a request, **/** to search, **Tab** for per-model usage and **r** to read a saved answer offline. Try the viewer with `npm run history -- demo` before recording anything.

```sh
npm run history -- on
npm run history -- list
npm run history -- stats --days 7
npm run history -- off
```

The SQLite database keeps up to 2,000 requests for 30 days by default. Explicit `store: false` saves at most metrics. Set `X-PromptPort-History: off` to skip a request entirely. The [history guide](docs/history.md) covers project and thread labels, request timing, filters, JSON exports, deletion and optional live replay.

## Connect a CLI

| Alias | Sign-in and behavior |
| --- | --- |
| `codex` | Run `codex login` and choose ChatGPT. The adapter checks `codex login status`. Live text uses [Codex app-server](https://learn.chatgpt.com/docs/app-server) over private standard I/O with an isolated ephemeral thread. Single responses and validated JSON use [Codex exec](https://learn.chatgpt.com/docs/non-interactive-mode). Streaming was verified with CLI 0.179.0. Incompatible clients can use `stream: false`. |
| `claude` | Run `claude auth login` and select your Claude plan. Check `claude auth status`. The adapter uses [print mode](https://code.claude.com/docs/en/headless), restricted mode, no tools, and no session persistence. It relays text deltas when available. |
| `gemini` | Use a Google account currently eligible for Gemini CLI. Run `npm exec --offline -- gemini` after installation to select an account. The adapter checks the Google login mode, applies a deny-all tool policy and reads [streaming events](https://geminicli.com/docs/cli/headless/). Google [ended consumer sign-in](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) for individual, AI Pro and AI Ultra accounts. A consumer subscription alone will not activate this adapter. |

These clients run locally and perform inference remotely. No API-key fallback, account rotation or cross-provider retry is configured. A provider can still charge for overages according to the settings on your account. Check overage and auto-purchase settings if your budget is fixed. A CLI can add significant agent context even to a short prompt.

Use the bridge for your own authorized development tasks. Keep it private. Provider terms determine which uses qualify. The bridge runs official CLI commands and does not extract session tokens or use the Sign in with ChatGPT developer flow. [OpenAI's separate sign-in terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) limit plan usage to the connected app. [Anthropic's authentication rules](https://code.claude.com/docs/en/legal-and-compliance) restrict routing other users' traffic through your subscription. CLI access alone does not establish permission to operate a shared service.

## Interface and configuration

| Method | Path | Supported behavior |
| --- | --- | --- |
| GET | `/health` | Checks the service. Use `npm run doctor` for clients. |
| GET | `/v1/models` and `/v1/models/{id}` | Lists configured aliases, including signed-out ones |
| POST | `/v1/chat/completions` | Text messages, `stream`, `stream_options.include_usage`, `response_format.type` |
| POST | `/v1/responses` | String or text message `input`, `instructions`, `stream`, `text.format.type` |

Every route requires `Authorization: Bearer <local token>`. Use JSON requests from your backend. The bridge binds to IPv4 loopback, rejects browser Origin and forwarded requests, and does not serve a public webpage.

- Use `system`, `developer`, `user` and `assistant` roles. Messages become a JSON transcript on stdin. CLI agents can apply their own instructions, so role semantics and output quality can differ from production APIs.
- Both routes accept `text` or `json_object` format. JSON mode prompts for one object, buffers it and validates it before sending anything. It cannot guarantee a particular schema.
- Responses are stateless. Omit `previous_response_id`, tool calls, images, file parts, embeddings, sampling controls and token caps. Unsupported parameters return a 400 error. Libraries that automatically supply `temperature` or `max_tokens` must omit them.
- A stream is successful only after its final event. Chat uses `[DONE]`. Responses uses `response.completed` or `response.incomplete`. Discard partial text if an error arrives or the connection closes early. Counts come from the CLI when available.

### Add a model

Add a key to the `models` object in [bridge.json](bridge.json) and restart. You can keep multiple aliases for one provider. Omit `model` to use the CLI's default selection.

```json
{
  "claude": { "provider": "claude" },
  "draft": { "provider": "claude", "model": "sonnet" },
  "review": { "provider": "codex" }
}
```

Only these configured names are routable. Callers cannot supply executable paths or arbitrary flags. For a new CLI, follow the [adapter guide](docs/extending.md) and [working interface example](examples/new-provider.ts).

| Setting | Default | Meaning |
| --- | --- | --- |
| `maxConcurrent` / `maxQueued` | 2 / 8 | Shared active and waiting request limits |
| `timeoutMs` | 120000 | Includes queueing, login check and generation |
| `maxRequestBytes` | 1048576 | JSON request limit |
| `maxOutputBytes` | 8388608 | Combined CLI stdout and stderr limit |
| `BRIDGE_CONFIG` / `BRIDGE_PORT` | `bridge.json` / 8787 | File and port overrides |
| `BRIDGE_TOKEN` | Generated on disk | Optional private token override of 16–256 URL-safe characters |
| `BRIDGE_CODEX_BIN`, `BRIDGE_CLAUDE_BIN`, `BRIDGE_GEMINI_BIN` | Found on PATH | Absolute executable path overrides |

Stop the server before editing configuration. Start it from the same project folder. Keep the same overrides when running management commands. To rotate the generated key, stop the server, unset `BRIDGE_TOKEN`, remove only `.local/bridge.key` and start again. Update your clients.

## Troubleshooting

| Error | What to check |
| --- | --- |
| 400 or 415 | Inspect `error.param`. Send text and `application/json`. Remove unsupported options. |
| 401 or 403 | Use the current local token and a direct loopback request from your backend. |
| 404 | Check the model alias and the `/v1` prefix. |
| 413 | Reduce the history or number of retrieved passages. |
| 429 | `queue_full` is local backpressure. `provider_rate_limit` comes from the provider. |
| 502 | Check CLI version and model access. Invalid JSON, tool events, incomplete output and oversized replies fail explicitly. |
| 503 | Run `npm run doctor`. Check sign-in and the executable path. API-key login is intentionally rejected. |
| 504 | Reduce concurrency or context. A timeout cancels local work but may still consume provider usage. |

See [design, trust boundaries and verification](docs/extending.md) for implementation details. Test again with the intended production model and API before shipping.
