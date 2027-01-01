# API and configuration reference

For installation and a first request, see the [README](../README.md). For conversation logs and replay, see [history](history.md).

## Sign in

You only need one of these clients. Install it and sign in from the same account that runs PromptPort.

| Model alias | CLI | Sign in |
| --- | --- | --- |
| `codex` | [Codex CLI](https://developers.openai.com/codex/cli/) | Run `codex login` and choose ChatGPT. |
| `claude` | [Claude Code](https://code.claude.com/docs/en/quickstart) | Run `claude auth login` with your Claude account. |
| `gemini` | [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) | Run `gemini` on your PATH. From a source checkout, use `npm exec --offline -- gemini` after installing dev dependencies. Select an eligible Google account. [Google ended consumer CLI access](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) for individual, AI Pro and AI Ultra accounts. |
| `cursor` | Cursor Agent | Run `cursor-agent login` and confirm with `cursor-agent status`. If your install only provides `agent`, set `BRIDGE_CURSOR_BIN` to its absolute path. |
| `copilot` | [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli) | Run `copilot login` and complete the GitHub prompt. Your account needs Copilot CLI access and available budget. |

Run `promptport doctor`. It checks local installations and available login modes without generating text. For Copilot it checks installation only. The first request verifies access. The command exits with status 1 if any configured CLI needs attention. The other clients still work. Run `promptport up` to start the background process, then `promptport status` to check it. Use `promptport stop` to stop it and cancel ongoing requests.

Use a [current Node.js LTS patch release](https://nodejs.org/en/download). The test suite covers the Node 22, 24 and 26 lines.

## Run from source

If you work on PromptPort itself, you can skip the global install. Run these in the repo root.

```sh
npm ci --ignore-scripts
npm run up
node examples/stream.mjs codex
npm stop
```

Use `npm start` for the foreground server, `npm run share -- --model claude` for sharing, or `npm run -s cli -- <command>` for any other command. For example, `npm run -s cli -- token | pbcopy` copies the local token on macOS.

### Switch from source to the installed CLI

The command you use to start the server determines where it keeps its key and history. Changing directories alone won’t switch the installed CLI to a checkout’s key.

| Started with | Default key | Read the key |
| --- | --- | --- |
| `promptport start` or `promptport up` | `~/.promptport/bridge.key` | `promptport token` from any directory |
| `npm start` or `npm run up` | `.local/bridge.key` in the checkout | `npm run -s cli -- token` from the repo root |

**To keep your existing key and history**, run these commands from the repo root in the terminal where you’ll use the installed CLI.

```sh
export PROMPTPORT_HOME="$PWD/.local"
export BRIDGE_CONFIG="$PWD/bridge.json"
promptport status
promptport token
```

These settings apply to the current shell. If the source server is already running, you can use it immediately. Otherwise, run `promptport up` before reading the token. Use the same settings in any other terminal where you manage this server.

**To start fresh with the installed defaults**, use a terminal without those overrides. Stop the source server with `npm stop` from the repo root before reusing port 8787. Run `promptport up`, then use `promptport token` to update your app’s API key. The checkout’s history stays in `.local/`.

The installed CLI reads `~/.promptport/bridge.json` if present and otherwise uses the [bundled defaults](../bridge.json). If you supplied `BRIDGE_TOKEN` at startup, that value takes precedence over the key file.

### Build the npm package locally

To test a checkout as an installed CLI, run these commands from the repo root.

```sh
npm ci --ignore-scripts
npm pack
```

Install the tarball using the filename printed by `npm pack`, for example `npm install -g ./promptport-1.2.1.tgz`. This replaces any existing global installation of PromptPort.

## Hosted apps

Use the address of the machine **making the API request**. A Python or Node backend running alongside PromptPort can call loopback directly. Browser code should go through your backend so the credential stays private. A hosted backend needs a route to your machine.

With [ngrok installed and configured](https://ngrok.com/docs/start), run `promptport share` for Claude or choose a configured alias with `promptport share --model codex`. Each run starts an independent listener on a fresh loopback port, launches the [ngrok agent](https://ngrok.com/docs/gateway/agent/cli) with request inspection disabled and checks for a public authentication challenge. You can leave `promptport start` running or use the share on its own. Keep port 8787 private.

1. Open the one-time setup link printed in the terminal on the computer running PromptPort. It expires in five minutes. Copy the temporary key and close that tab.
2. In the hosted app, choose an OpenAI-compatible server. Enter the printed HTTPS base URL ending in `/v1`, the temporary key and the exact model alias. If the app asks for a provider type, pick **Local / self-hosted** and **Other OpenAI-compatible server**.
3. Test the connection. Keep the terminal open during the test. Ctrl+C ends the session and invalidates the key. For a new session, update both the URL and key in your app.

Only `GET /v1/models` and `POST /v1/chat/completions` are available. A share exposes one model and records no PromptPort history. It lasts 30 minutes and accepts up to 12 generation attempts, including tool checks and follow-ups. Listing models is free. Requests are limited to 192 KiB, 75 seconds and 2 MiB of CLI output. Stricter local limits still apply. One job runs at a time with at most one queued.

The hosted backend receives the temporary key and the tunnel operator handles the traffic. Anyone with the URL and key can use the remaining allowance. Use a trusted backend and test data. Keep your regular PromptPort token, CLI credentials and ngrok authtoken out of the hosted app.

### Bring your own tunnel

```sh
promptport share --model claude --external https://dev.example.com --port 8788
```

Replace the example origin with your tunnel’s public HTTPS origin, without a path. Configure your tunnel separately to forward to `http://127.0.0.1:8788` on this computer. Preserve `Host: dev.example.com` and set a single `X-Forwarded-Proto: https`. If present, `X-Forwarded-Host` must match the public host. The listener rejects `Origin` and `Forwarded` headers. Disable request logging or inspection on the tunnel.

The default external port is 8788. PromptPort starts only the restricted listener in this mode. You manage the tunnel, check its public routing from your app and stop it separately when finished.

## curl and Postman

With the installed server running, set these variables in the shell that will run your app. From a source checkout, replace `promptport token` with `npm run -s cli -- token`. If you set your own `BRIDGE_TOKEN` before startup, keep that value and set only the URL.

```sh
export BRIDGE_URL="http://127.0.0.1:8787/v1"
export BRIDGE_TOKEN="$(promptport token)"
```

This sends a live request. The header goes to curl on stdin to keep the token out of the process arguments. The `-N` flag lets curl print each event as it arrives.

```sh
printf 'Authorization: Bearer %s\n' "$BRIDGE_TOKEN" | curl -N --noproxy '*' "$BRIDGE_URL/chat/completions" \
  -H @- -H "Content-Type: application/json" \
  -d '{
    "model": "codex",
    "stream": true,
    "messages": [{"role":"user","content":"Write a short reminder to return a library book."}]
  }'
```

For Postman, import the [streaming collection](../examples/PromptPort.postman_collection.json) and set `bridge_token` in a private local environment. The collection variable `model` defaults to `codex`. On macOS, `printf '%s' "$BRIDGE_TOKEN" | pbcopy` copies the token without a newline. Keep it out of exported collections.

## SDK examples

Run the examples from this repository after startup. For the installed CLI, first export `BRIDGE_TOKEN` as shown [above](#curl-and-postman). The examples already read the source checkout’s token when the variable is unset. Each sends one live request. Change the final argument to switch providers. For the Python examples install the SDK with `python3 -m pip install openai` in your virtual environment.

| Example | Command |
| --- | --- |
| [One chat reply with fetch](../examples/chat.mjs) | `node examples/chat.mjs codex` |
| [Stream Chat Completions with the Node SDK](../examples/stream.mjs) | `node examples/stream.mjs claude` |
| [Stream Responses with the Python SDK](../examples/stream.py) | `python3 examples/stream.py codex` |
| [Answer a question using a retrieved passage](../examples/rag.py) | `python3 examples/rag.py claude` |

In your own app, pass the local URL as `base_url` in Python or `baseURL` in Node.js. Use the local token for `api_key` or `apiKey`. Keep retrieval and embedding generation in your app. Include only passages you can share with the selected provider.

## Endpoints

By default, PromptPort listens on `127.0.0.1:8787`. Send `Authorization: Bearer <BRIDGE_TOKEN>` with every request, including health checks. Use `Content-Type: application/json` for POST requests. The SDK base URL includes `/v1`. The health check sits outside it.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/health` | Reports whether the bridge is responding. |
| GET | `/v1/models` | Lists configured aliases, including CLIs that still need a login. |
| GET | `/v1/models/{id}` | Looks up one alias and its provider. |
| POST | `/v1/chat/completions` | Takes `model` and `messages`. Read `choices[0].message.content` or `choices[0].message.tool_calls`. |
| POST | `/v1/responses` | Takes `model`, `input` and optional `instructions`. The answer is in `output[0].content[0].text`. The SDK also exposes `output_text`. |

With the [environment variables set](#curl-and-postman), you can check the connection without spending any provider allowance.

```sh
printf 'Authorization: Bearer %s\n' "$BRIDGE_TOKEN" | curl -sS --noproxy '*' -H @- "${BRIDGE_URL%/v1}/health"
printf 'Authorization: Bearer %s\n' "$BRIDGE_TOKEN" | curl -sS --noproxy '*' -H @- "$BRIDGE_URL/models"
```

The first call should return `{"status":"ok"}`. Use `promptport doctor` to check the CLI logins separately.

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

Omit image and file inputs, embeddings and `previous_response_id`. The CLI controls sampling and output length. Ordinary local text requests reject sampling and token options. For compatibility with hosted clients, shared chat and function requests accept numeric `temperature`, `top_p`, `max_tokens` and `max_completion_tokens` as ignored hints. Test again with your production provider before shipping.

### Function calls

Both local and shared Chat Completions support [function tools](https://developers.openai.com/api/docs/guides/function-calling?api-mode=chat). The model proposes one call at a time. Your app decides whether to run it. CLI shell, file and other agent tools remain disabled.

```json
{
  "model": "claude",
  "messages": [{ "role": "user", "content": "Find book 17." }],
  "tools": [{
    "type": "function",
    "function": {
      "name": "lookup_book",
      "parameters": {
        "type": "object",
        "properties": { "id": { "type": "integer" } },
        "required": ["id"],
        "additionalProperties": false
      }
    }
  }],
  "tool_choice": "required"
}
```

For a proposed call, `finish_reason` is `tool_calls`. Read `message.tool_calls[0]` or the streamed `delta.tool_calls[0]`. Parse the JSON string in `function.arguments`, validate it against your full schema and check the user’s permissions. To continue, append the returned assistant message and a `{"role":"tool","tool_call_id":"<returned id>","content":"<result>"}` message. Send the conversation again with `tool_choice: "auto"` so the assistant can answer.

`tool_choice` accepts `auto`, `none`, `required` or a named function. PromptPort checks the function name and common argument constraints, including required properties, types, enums and basic bounds. It rejects `strict: true`, JSON response format combined with functions and tool definitions on Responses. Function turns wait for a complete validated proposal or answer, even with streaming enabled. An invalid proposal returns 502. These turns save at most metrics in local history.

### Streaming

Set `"stream": true` for server-sent events. PromptPort forwards text as soon as the CLI emits it. Some clients may return a whole answer at once. Read each event as it arrives and flush each piece to the UI. Calling `response.text()` first will make the UI wait for the whole reply.

| API | Read text from | How to tell it finished |
| --- | --- | --- |
| Chat Completions | `choices[0]?.delta.content` | Check `finish_reason` for `stop`, `length` or `tool_calls`. The raw stream ends with `[DONE]`. |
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

The keys in `models` in [bridge.json](../bridge.json) are the names your app can request. To add a model to an installed CLI, copy the full file to `~/.promptport/bridge.json`, edit the models section and restart with `promptport stop` and `promptport up`. If you already have a custom file, add the new aliases to its existing `models` object. For example, this configuration includes two ways to call Claude.

```json
{
  "models": {
    "claude": { "provider": "claude" },
    "draft": { "provider": "claude", "model": "sonnet" },
    "codex": { "provider": "codex" },
    "cursor": { "provider": "cursor" },
    "copilot": { "provider": "copilot" }
  }
}
```

Keep the other top-level settings in the file. Use `model: "draft"` in your SDK to select that model. With no inner `model` field, Copilot uses `auto` and the other CLIs use their defaults. For a specific upstream model, use the ID shown by `cursor-agent --list-models` or Copilot’s `/model` menu. A request can only select a configured alias. PromptPort doesn't retry on a second provider.

| Adapter | How it runs |
| --- | --- |
| Codex | Checks `codex login status` for a ChatGPT login. Streamed text uses [app-server](https://learn.chatgpt.com/docs/app-server) with an ephemeral thread. Single replies and JSON use [codex exec](https://learn.chatgpt.com/docs/non-interactive-mode). |
| Claude Code | Checks [`claude auth status`](https://code.claude.com/docs/en/cli-reference) for a first-party Claude account. Uses print mode with tools and session persistence disabled. |
| Gemini | Checks for Google sign-in in the CLI settings. Only a live call verifies account eligibility. The adapter requests a deny-all tool policy and reads [Gemini CLI events](https://geminicli.com/docs/cli/headless/). |
| Cursor Agent | Checks `cursor-agent status` and uses sandboxed Ask mode with project permission rules. PromptPort streams partial text and checks the final answer for consistency. Some versions omit token counts. |
| GitHub Copilot CLI | Uses [programmatic mode](https://docs.github.com/en/copilot/how-tos/copilot-cli/automate-copilot-cli/run-cli-programmatically) with streaming JSON events and automatic model selection unless pinned. Token counts come from the CLI’s per-request usage report when available. |

For a new provider, see the [adapter guide](extending.md) and [example implementation](../examples/new-provider.ts).

### Why does package.json list Gemini CLI?

`npm install -g promptport` installs only PromptPort. It uses Node’s built-in modules and runs the provider CLI you choose. Install and sign in to the CLIs you plan to use.

In a source checkout, `npm ci --ignore-scripts` also installs development tools. Two of them help contributors check compatibility.

- `@google/gemini-cli` gives contributors the same version for checking Gemini flags, tool restrictions and streaming events. Run `npm exec --offline -- gemini --version` to see the pinned version. The build and offline tests work without the Gemini executable.
- `openai` is the OpenAI JavaScript SDK. The [streaming example](../examples/stream.mjs) and the package installation test use it to make requests to PromptPort.

## Settings

Use the same [configuration and state directory](#run-from-source) for server, history and management commands. Restart after changing `bridge.json`. The history viewer's recording mode takes effect immediately.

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
| `PROMPTPORT_HOME` | Private directory for the token, history and control socket. Defaults to `~/.promptport` when installed and `.local` for source commands. |
| `BRIDGE_CONFIG` | Path to a different configuration file. Overrides both the installed and source defaults. |
| `BRIDGE_NGROK_BIN` | Absolute path to the ngrok agent if it is missing from PATH. |
| `BRIDGE_PORT` | Overrides the configured port. Use the same value for management commands and bundled examples. |
| `BRIDGE_TOKEN` | Overrides the generated key. Use a private, random token of 16 to 256 URL-safe characters. |
| `BRIDGE_CODEX_BIN`, `BRIDGE_CLAUDE_BIN`, `BRIDGE_GEMINI_BIN`, `BRIDGE_CURSOR_BIN`, `BRIDGE_COPILOT_BIN` | Absolute path to a CLI if the executable on `PATH` is missing or incorrect. |
| `BRIDGE_URL` | Used by the curl commands above. Set it to match the bridge address. |

The bundled examples read `BRIDGE_PORT` and default to 8787. If you change ports, stop the instance on its original port first. Update the URL in your app and Postman too. Give the SDK a little more time than the bridge deadline. The examples use 130 seconds and disable automatic retries to avoid repeating a request.

## Privacy and account usage

Keep the token on your backend. The bridge rejects a prompt containing the exact active token before it reaches the CLI. It cannot detect arbitrary secrets. The local server rejects requests with an `Origin` header or forwarding headers. Anyone who can read your local token can spend your provider allowance. Keep the port private and don't forward it to other machines.

By default, the installed CLI creates `~/.promptport/bridge.key` at startup. Source commands use `.local/bridge.key`. To rotate it, stop the server, unset `BRIDGE_TOKEN`, remove only that key file and start again. Update clients with the new token. If you supplied an override, replace it on both sides instead. PromptPort checks that your account owns the state directory and its private files. Use mode 700 for the directory and 600 for the token and history files. Keep them as regular files without links.

The adapters call the installed CLIs with their existing sign-ins. If a login fails, PromptPort returns an error without attempting to use a provider API key. The provider receives your messages, including any retrieved documents, and applies its own data and billing rules. Check your account's overage settings. Use an account authorized for your workflow and keep other users' traffic off your login. See [Codex authentication](https://developers.openai.com/codex/auth/), [Anthropic's usage rules](https://code.claude.com/docs/en/legal-and-compliance) and [Gemini CLI eligibility](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals).

Cursor and Copilot can retain local sessions independently of PromptPort history. PromptPort disables Copilot session sync for each request and removes the temporary usage report when the request ends.

For details on subprocesses, file access and the limits of tool restrictions, see [trust boundaries](extending.md#trust-boundaries).

## Troubleshooting

Look at `error.code` and `error.param` first. If you enabled history, you can search for the response's `x-request-id` in the viewer.

| Symptom | What to check |
| --- | --- |
| `Missing local token` | Start the installed server once with `promptport start`. If you already have a server running from the repository, [check which key it uses](#switch-from-source-to-the-installed-cli). |
| Connection refused | Run `promptport status`. Use `promptport start` to see startup errors if the bridge is stopped. |
| 400 or 415 | Remove unsupported fields and send uncompressed JSON with the correct content type. |
| 401 | Check that the bearer token matches the running instance. If you set `BRIDGE_TOKEN` before startup, the file may be absent or out of date. |
| 403 | Call the loopback URL directly from your backend. Check for an `Origin` or forwarding header. For a share, check the tunnel’s host and HTTPS headers. |
| 404 | Check the model alias and path. Use the `/v1` prefix for model and generation routes. |
| 409 | The running bridge maps a replay alias to a different provider. Check your configuration and restart the bridge before retrying. |
| 413 | Trim prior messages or retrieved passages. |
| 429 | `queue_full` means the local queue is full. `provider_rate_limit` comes from the selected provider. A Copilot organization budget error requires an available allowance or an administrator’s help. `session_limit` means the share has used its allowance. |
| 502 | Check the CLI version and model access. Invalid JSON, a tool event, an incomplete stream or excessive CLI output can also cause this error. |
| 503 | Run `promptport doctor`. Check the executable path and sign-in method. The adapters reject API-key logins. |
| 504 | The job exceeded the bridge deadline. Try less context or fewer concurrent requests. |
