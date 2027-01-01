# Adding a provider

Use [bridge.json](../bridge.json) for another model supported by an existing CLI. Add a provider when the executable, authentication check or output protocol changes.

## Request path

```text
Python or Node backend
  → api/server.ts            Routing, timeouts and disconnects
  → api/http.ts              Local or shared access, header checks and bounded body reads
  → api/request.ts           Incoming API contract and model alias lookup
  → api/functions.ts         Optional function proposal and tool result translation
  → core/generate.ts         Queue, fresh directory, transcript, result validation
  → providers/<name>.ts      Login check, argument list, event decoding
  → core/process.ts          Child process, stdout framing and cancellation
  → api/output.ts            Chat or Responses envelope and SSE events
  → history/record.ts        Optional metrics or transcript, one SQLite entry per attempt
```

The installed CLI and the source commands use the same server. `share/command.ts` adds a short-lived session, a restricted configuration and a tunnel. App-defined functions use text generation with a validated JSON reply. Providers must continue to disable their own agent tools.

The adapter interface is [Provider](../src/core/types.ts). Implementations are trusted local code. The HTTP layer never loads a module or command supplied by the caller.

For [local history](history.md), return the optional `upstream` model name and `usage` counts in the decoder’s `finish()` result when the CLI reports them. Do not estimate token counts. The bridge records timings centrally and never needs raw CLI events in its database.

## Add another adapter

1. Copy [new-provider.ts](../examples/new-provider.ts) to `src/providers/example.ts`. Update the relative imports from `../src/core/` to `../core/`. Replace the illustrative binary and flags with a client that supports headless input and an explicit tools-off mode.
2. Choose a unique lowercase `id` and a `binary` name. The executable resolver automatically supports `BRIDGE_EXAMPLE_BIN` for the ID `example`. Only absolute override paths are accepted.
3. Implement `check(probe)` if a documented login-status command exists. Require the intended account type. Throw `authError(id)` on missing or uncertain login. Supply `signInHint` for the doctor command. Use `prepare(cwd, probe)` to write settings in a fresh private directory. Use `environment(cwd)` only for fixed adapter settings. Never spread `process.env` or include caller input.
4. Return `{args, input}` from `launch`. Put user data only in `input`. Use the configured model when supplied. Never splice a prompt into shell text. Require a non-interactive, text-only mode. Treat an unsupported security flag as an error.
5. Choose a wire format and implement a fresh `decoder(cwd)` for each request. The directory is available for CLIs that write a separate usage report. Return visible text from `push`, then return `{finish: "stop", usage}` from `finish`. Omit unknown usage. Never publish private reasoning, progress messages, tool arguments or error diagnostics.
6. Import the provider in [src/providers/index.ts](../src/providers/index.ts) and add it to the array passed to `registry`. Add an alias such as `"experiment": {"provider": "example"}` inside `models`. Run `npm run typecheck`, `npm test` and `npm run doctor`, then restart the service.

| `wire` | What arrives in `push` | Success condition |
| --- | --- | --- |
| `jsonl` (default) | One parsed event at a time | Require the provider's completion event and a clean exit |
| `json` | One parsed JSON value after exit | Check provider status and output fields |
| `text` | One buffered string after exit | Only suitable when stdout contains the answer alone and errors have nonzero exit codes |

The runner decodes UTF-8 across chunk boundaries and handles unterminated final lines. For a CLI that reports both deltas and a full result, emit only the unsent suffix and reject conflicting results. See [Claude](../src/providers/claude.ts). Filter out commentary, tool events and reasoning before forwarding text. Buffer unclassified text until a visible answer can be identified.

### Streaming protocols

A CLI that writes JSON Lines in response to one prompt only needs `launch` and `decoder`. Each string returned by `push` is delivered immediately to a streaming text client. See [Cursor](../src/providers/cursor.ts) for partial text followed by a snapshot and [Copilot](../src/providers/copilot.ts) for separate delta and message events.

Implement `streamSession(prompt, model)` when a CLI needs a conversation over stdin. The returned `StreamSession` has its own `args`, `start(channel)`, `push(event)` and `finish()`. Use `channel.send(message)` for JSON Lines and call `channel.end()` after the provider confirms completion. The runner still enforces the shared output limit, timeout, process cleanup and HTTP backpressure. Every request gets a fresh session. The adapter uses the ordinary launch path for non-streaming requests and validated JSON.

[Codex streaming](../src/providers/codex-stream.ts) opens a private [app-server](https://learn.chatgpt.com/docs/app-server) process. It verifies the account, requests an isolated thread without tools or environments, then starts one turn. The experimental isolation fields were tested with CLI 0.179.0. Before sending a prompt, PromptPort checks that the session is ephemeral and read-only, with sandbox network access disabled and no loaded instruction files. The decoder matches deltas to thread, turn and item IDs, sends only answer text and checks each item against its completed snapshot. A mismatch or interrupted turn fails the stream. PromptPort never retries the same prompt automatically on another transport.

The HTTP tests include a synchronization check for each CLI and both endpoints. A fixture emits part of the answer and waits for a signal from the HTTP reader before it may produce the rest. This detects end-of-turn buffering without relying on latency thresholds.

## Trust boundaries

- Use a trusted, private machine. The HTTP token controls access to generation. Treat every program that can read that token as capable of spending your plan allowance. The background control socket stays inside the private state directory.
- Executables inherit a short list of system environment variables, including HOME and absolute PATH entries. They need access to their normal sign-in stores. The bridge does not copy login credentials or load application secret files. Gemini checks the selected login method in its settings. Official clients may independently use their own local files, managed policies and remote services.
- Each run starts in an empty temporary directory and uses a separate process group. A timeout, client disconnect or shutdown cancels queued work and signals active groups. An unresponsive process receives SIGKILL after a short grace period. Local cancellation cannot recall a prompt that has already left the machine.
- The adapters request restrictive settings. Codex disables shell, web search and several agent features. Claude requests empty tools and strict MCP handling. Gemini installs a per-request settings file and passes [deny rules](../src/providers/deny-tools.toml). Cursor requests sandboxed Ask mode and supplies project deny rules. Copilot disables process spawning, restricts [available tools](https://docs.github.com/en/copilot/how-tos/copilot-cli/use-copilot-cli/allowing-tools), and disables hooks and discovered MCP servers for the request. Unknown flags can require a CLI upgrade. Managed settings can take precedence. Rejecting a tool event is a secondary check and cannot undo a tool that has already run.
- A working directory and CLI flags do not provide full OS isolation. Use a separate restricted OS account or VM for untrusted material. Keep private keys and sensitive data out of prompts. History is disabled by default. Full mode stores plaintext prompts and replies in the project’s private SQLite database. Each provider controls its own retention and billing.
- Keep the local port private. Use only the [temporary share listener](reference.md#hosted-apps) for your own hosted development backend. Keep subscription logins private. A program using the same OS account is inside the trust boundary.

## Verification

Run `npm ci --ignore-scripts` and `npm run check` before opening a pull request. This checks types, formatting and offline tests, builds a tarball and exercises the installed command in a disposable npm prefix. `npm pack` compiles the TypeScript and includes the Gemini policy. Run `npm run format` to apply the project style.

`npm test` uses a local fixture executable and ephemeral HTTP listeners. The suite exercises the real subprocess runner, request translator, streaming encoders, queue and cancellation. It requires no CLI logins. Add fixture events for your provider's normal, empty, malformed, tool, quota, cancellation and unsuccessful-exit cases. Test with a non-ASCII string that spans two output chunks.

Provider checks on macOS with Node 22.14.0 covered the following cases.

| CLI | What was verified |
| --- | --- |
| Codex 0.179.0 | Live Chat Completions streaming with history enabled in a temporary directory. |
| Claude Code 2.1.352 | Live Responses streaming with history enabled in a temporary directory. |
| Gemini CLI 0.74.1 | CLI flags and missing authentication. Successful responses used local fixtures. |
| Cursor Agent 2026.01.23-916f423 | Live streaming on both endpoints, a function proposal and a follow-up using the result. |
| GitHub Copilot CLI 1.0.129 | Live streaming on both endpoints, a function proposal and a follow-up using the result. The published PromptPort 1.2.0 package also returned valid JSON and recorded matching token counts in metrics mode. Separate checks covered sign-in and quota errors. |
