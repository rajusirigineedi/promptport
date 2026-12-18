# API and configuration reference

For installation and a first request, see the [README](../README.md). For conversation logs and replay, see [history](history.md).

## Endpoints

By default, PromptPort listens on `127.0.0.1:8787`. Send `Authorization: Bearer <BRIDGE_TOKEN>` with every request, including health checks. Use `Content-Type: application/json` for POST requests. The SDK base URL includes `/v1`. The health check sits outside it.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Reports whether the bridge is responding. |
| GET | `/v1/models` | Lists configured aliases, including CLIs that still need a login. |
| GET | `/v1/models/{id}` | Looks up one alias and its provider. |
| POST | `/v1/chat/completions` | Takes `model` and `messages`. The answer is in `choices[0].message.content`. |
| POST | `/v1/responses` | Takes `model`, `input` and optional `instructions`. The answer is in `output[0].content[0].text`. The SDK also exposes `output_text`. |

With the [environment variables set](../README.md#connect-your-app), you can check the connection without spending any provider allowance.

```sh
curl -sS -H "Authorization: Bearer $BRIDGE_TOKEN" "${BRIDGE_URL%/v1}/health"
curl -sS -H "Authorization: Bearer $BRIDGE_TOKEN" "$BRIDGE_URL/models"
```

The first call should return `{"status":"ok"}`. Use `npm run doctor` to check the CLI logins separately.

### Text and conversation state

Chat Completions accepts a list of messages. Responses accepts a string or a list of messages. Each message needs a role and text content. Supported roles are `system`, `developer`, `user` and `assistant`. PromptPort passes these messages to the CLI as a transcript. The CLI can supply instructions of its own.

For a follow-up, include the earlier question and answer in the request. This example is a Chat Completions body.

```json
{
  "model": "claude",
  "messages": [
    { "role": "user", "content": "The library closes at 6 pm on Fridays. Can I come at 5 pm?" },
    { "role": "assistant", "content": "Yes. You'll have an hour before closing." },
    { "role": "user", "content": "What if I'm 20 minutes late?" }
  ]
}
```

The optional history viewer doesn't supply context to future requests. Omit `store` to follow your [local recording mode](history.md#choose-what-to-save). Set `store` to `false` to save at most metrics. Setting it to `true` returns a 400 error.

The bridge accepts one text answer per request. Omit tool calls, image and file inputs, embeddings, sampling options, token caps and `previous_response_id`. If a library adds fields such as `temperature` automatically, check the outgoing JSON when you get a 400.

### Streaming

Set `"stream": true` for server-sent events. Read each event as it arrives and flush each piece to the UI. Calling `response.text()` first will make the UI wait for the whole reply.

| API | Read text from | How to tell it finished |
| --- | --- | --- |
| Chat Completions | `choices[0]?.delta.content` | Check `finish_reason` for `stop` or `length`. The raw stream ends with `[DONE]`. |
| Responses | `delta` on `response.output_text.delta` | Look for `response.completed` or `response.incomplete`. The final response repeats the accumulated text. |

For Chat Completions, request usage with `"stream_options": {"include_usage": true}`. If the CLI reports counts, the usage chunk has an empty `choices` array. Responses includes usage in the final response when available.

A failure before the first text arrives returns an HTTP error. Once streaming has begun, an error can arrive inside a 200 response. Discard partial text after an error or an unexpected disconnect. Closing the connection cancels local work. Any prompt already sent to the provider may still count toward usage.

### JSON output

Ask for an object in the prompt and use the format field for your endpoint.

| Endpoint | Add to the request body |
| --- | --- |
| Chat Completions | `"response_format": {"type": "json_object"}` |
| Responses | `"text": {"format": {"type": "json_object"}}` |

PromptPort checks that the answer parses as one JSON object before returning it, even when streaming. Your app still needs to check required fields and types.

## Choose a CLI and model

The keys in `models` in [bridge.json](../bridge.json) are the names your app can request. To add a model, stop the bridge with `npm stop`, edit that section, then run `npm run up`. For example, this configuration offers two ways to call Claude and one to call Codex.

```json
{
  "models": {
    "claude": { "provider": "claude" },
    "draft": { "provider": "claude", "model": "sonnet" },
    "codex": { "provider": "codex" }
  }
}
```

Keep the other top-level settings in the file. Use `model: "draft"` in your SDK to select the pinned model. Omitting the inner `model` field in the configuration lets the CLI pick its default. A request can only select a configured alias. PromptPort doesn't retry on a second provider.

| Adapter | How it runs |
| --- | --- |
| Codex | Checks `codex login status` for a ChatGPT login. Streamed text uses [app-server](https://learn.chatgpt.com/docs/app-server) with an ephemeral thread. Single replies and JSON use [codex exec](https://learn.chatgpt.com/docs/non-interactive-mode). |
| Claude Code | Checks [`claude auth status`](https://code.claude.com/docs/en/cli-reference) for a first-party Claude account. Uses print mode with tools and session persistence disabled. |
| Gemini | Checks for Google sign-in in the CLI settings. Only a live call verifies account eligibility. The adapter requests a deny-all tool policy and reads [Gemini CLI events](https://geminicli.com/docs/cli/headless/). |

The server uses Node's built-in modules. `npm ci --ignore-scripts` installs development tools, the Node SDK example dependency and the optional Gemini CLI. If your chosen CLI is already on `PATH`, the server and offline tests can run without installing packages.

For a new provider, see the [adapter guide](extending.md) and [example implementation](../examples/new-provider.ts).

## Settings

Run the bridge, history viewer and management commands from the same project folder. Restart after changing `bridge.json`. The history viewer's recording mode takes effect immediately.

| Setting in `bridge.json` | Default | Meaning |
| --- | --- | --- |
| `port` | `8787` | Loopback port. Run one instance per port. |
| `maxConcurrent` | `2` | How many CLI jobs can run at once. |
| `maxQueued` | `8` | How many additional jobs can wait. |
| `timeoutMs` | `120000` | Deadline for queueing, login checks and generation together. |
| `maxRequestBytes` | `1048576` | Maximum request body size, 1 MiB. |
| `maxOutputBytes` | `8388608` | Maximum combined CLI stdout and stderr, 8 MiB. |
| `history` | Off | [Recording modes and retention](history.md#retention-and-deletion). |

| Environment variable | Purpose |
| --- | --- |
| `BRIDGE_CONFIG` | Path to a different configuration file. Defaults to `bridge.json`. |
| `BRIDGE_PORT` | Overrides the configured port. Use the same value for management commands and bundled examples. |
| `BRIDGE_TOKEN` | Overrides the generated key. Use a private, random token of 16 to 256 URL-safe characters. |
| `BRIDGE_CODEX_BIN`, `BRIDGE_CLAUDE_BIN`, `BRIDGE_GEMINI_BIN` | Absolute path to a CLI if the executable on `PATH` is missing or incorrect. |
| `BRIDGE_URL` | Used by the README SDK snippets and curl commands. Set it to match the bridge address. |

The bundled examples read `BRIDGE_PORT` and default to 8787. If you change ports, stop the instance on its original port first. Update the URL in your app and Postman too. Give the SDK a little more time than the bridge deadline. The examples use 130 seconds and disable automatic retries to avoid repeating a request.

## Privacy and account usage

Keep the token on your backend. PromptPort rejects browser requests with an `Origin` header and requests with forwarding headers. Anyone who can read your local token can spend your provider allowance. Keep the port private and don't forward it to other machines.

By default, PromptPort generates `.local/bridge.key` at startup. To rotate it, stop the server, unset `BRIDGE_TOKEN`, remove only that key file and start again. Update clients with the new token. If you supplied an override, replace it on both sides instead.

The adapters call the installed CLIs with their existing sign-ins. If a login fails, PromptPort returns an error without attempting to use a provider API key. The provider receives your messages, including any retrieved documents, and applies its own data and billing rules. Check your account's overage settings. Use an account authorized for your workflow and keep other users' traffic off your login. See [Codex authentication](https://developers.openai.com/codex/auth/), [Anthropic's usage rules](https://code.claude.com/docs/en/legal-and-compliance) and [Gemini CLI eligibility](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals).

For details on subprocesses, file access and the limits of tool restrictions, see [trust boundaries](extending.md#trust-boundaries).

## Troubleshooting

Look at `error.code` and `error.param` first. If you enabled history, you can search for the response's `x-request-id` in the viewer.

| Symptom | What to check |
| --- | --- |
| Connection refused | Run `npm run status` in the project folder. Use `npm start` to see startup errors if the bridge is stopped. |
| 400 or 415 | Remove unsupported fields and send uncompressed JSON with the correct content type. |
| 401 | Check that the bearer token matches the running instance. If you set `BRIDGE_TOKEN` before startup, the file may be absent or out of date. |
| 403 | Call the loopback URL directly from your backend. Check for an `Origin` or forwarding header. |
| 404 | Check the model alias and path. Use the `/v1` prefix for model and generation routes. |
| 413 | Trim prior messages or retrieved passages. |
| 429 | `queue_full` means the local queue is full. `provider_rate_limit` comes from the selected provider. |
| 502 | Check the CLI version and model access. Invalid JSON, a tool event, an incomplete stream or excessive CLI output can also cause this error. |
| 503 | Run `npm run doctor`. Check the executable path and sign-in method. The adapters reject API-key logins. |
| 504 | The job exceeded the bridge deadline. Try less context or fewer concurrent requests. |
