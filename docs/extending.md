# Adding a provider

Use [bridge.json](../bridge.json) for another model supported by an existing CLI. Add a provider when the executable, authentication check or output protocol changes.

## Request path

```text
Python or Node backend
  → api/server.ts            Loopback and token checks, timeouts, disconnects
  → api/request.ts           Incoming API contract and model alias lookup
  → core/generate.ts         Queue, fresh directory, transcript, result validation
  → providers/<name>.ts      Login check, argument list, event decoding
  → core/process.ts          Child process, stdout framing and cancellation
  → api/output.ts            Chat or Responses envelope and SSE events
```

The adapter interface is [Provider](../src/core/types.ts). Implementations are trusted local code. The HTTP layer never loads a module or command supplied by the caller.

## Add a fourth adapter

1. Copy [new-provider.ts](../examples/new-provider.ts) to `src/providers/example.ts`. Update the relative imports from `../src/core/` to `../core/`. Replace the illustrative binary and flags with a client that supports headless input and an explicit tools-off mode.
2. Choose a unique lowercase `id` and a `binary` name. The executable resolver automatically supports `BRIDGE_EXAMPLE_BIN` for the ID `example`. Only absolute override paths are accepted.
3. Implement `check(probe)` if a documented login-status command exists. Require the intended account type. Throw `authError(id)` on missing or uncertain login. Supply `signInHint` for the doctor command. The optional `prepare(cwd)` runs in a fresh private directory.
4. Return `{args, input}` from `launch`. Put user data only in `input`. Use the configured model when supplied. Never splice a prompt into shell text. Require a non-interactive, text-only mode. Treat an unsupported security flag as an error.
5. Choose a wire format and implement a fresh `decoder()` for each request. Return visible text from `push`, then return `{finish: "stop", usage}` from `finish`. Omit unknown usage. Never publish private reasoning, progress messages, tool arguments or error diagnostics.
6. Import the provider in [src/providers/index.ts](../src/providers/index.ts) and add it to `registry([codex, claude, gemini, example])`. Add an alias such as `"experiment": {"provider": "example"}` inside `models`. Run `npm run typecheck`, `npm test` and `npm run doctor`, then restart the service.

| `wire` | What arrives in `push` | Success condition |
| --- | --- | --- |
| `jsonl` (default) | One parsed event at a time | Require the provider's completion event and a clean exit |
| `json` | One parsed JSON value after exit | Check provider status and output fields |
| `text` | One buffered string after exit | Only suitable when stdout contains the answer alone and errors have nonzero exit codes |

The runner decodes UTF-8 across chunk boundaries and handles unterminated final lines. For a CLI that reports both deltas and a full result, emit only the unsent suffix and reject conflicting results. See [Claude](../src/providers/claude.ts). For a CLI with commentary alongside the final answer, hold back output until the final event. See [Codex](../src/providers/codex.ts).

## Trust boundaries

- Use a trusted, private machine. The HTTP token controls access to generation. Treat every program that can read that token as capable of spending your plan allowance. The background control socket stays inside `.local`.
- Executables inherit a short list of system environment variables, including HOME and absolute PATH entries. They need access to their normal sign-in stores. The bridge does not copy login credentials or load application secret files. Gemini checks the selected login method in its settings. Official clients may independently use their own local files, managed policies and remote services.
- Each run starts in an empty temporary directory and uses a separate process group. A timeout, client disconnect or shutdown cancels queued work and signals active groups. An unresponsive process receives SIGKILL after a short grace period. Local cancellation cannot recall a prompt that has already left the machine.
- The adapters request restrictive settings. Codex disables shell, web search and several agent features. Claude requests empty tools and strict MCP handling. Gemini installs a per-request settings file and passes [deny rules](../src/providers/deny-tools.toml). Unknown flags can require a CLI upgrade. Managed settings can take precedence. Rejecting a tool event is a secondary check and cannot undo a tool that has already run.
- A working directory and CLI flags do not provide full OS isolation. Use a separate restricted OS account or VM for untrusted material. Keep private keys and sensitive data out of prompts. The bridge has no response database or prompt logs. Each provider controls its own retention and billing.
- Limit exposure by keeping this process on loopback. Never forward the port or share a subscription login. A program using the same OS account is inside the trust boundary.

## Verification

`npm test` uses a local fixture executable and ephemeral HTTP listeners. The suite exercises the real subprocess runner, request translator, streaming encoders, queue and cancellation. It requires no CLI logins. Add fixture events for your provider's normal, empty, malformed, tool, quota, cancellation and unsuccessful-exit cases. Test with a non-ASCII string that spans two output chunks.

The original build was checked on macOS with Node 22.14.0. Codex 0.179.0 returned live Chat Completions and Responses results through the official Node and Python SDKs. Claude Code 2.1.330 and Gemini CLI 0.74.1 were checked for command-line behavior and missing authentication. Their successful response paths used local fixtures. This distinction matters when clients change their event formats.

For a live smoke test, start with `node examples/chat.mjs <alias>`, then `node examples/stream.mjs <alias>` and `python3 examples/rag.py <alias>`. Each sends a real generation request. Install the OpenAI Python package in the Python environment used for the last command.
