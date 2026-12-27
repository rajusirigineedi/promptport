# PromptPort history

With the installed CLI, try the sample conversations first. From a source checkout, replace `promptport history` with `npm run history --` in the following examples.

```sh
promptport history demo
```

The demo runs in a disposable folder and uses no provider allowance. To start recording new conversations, open the real viewer.

```sh
promptport history
```

Press **c** and then **f** for full conversations or **m** for metrics only. Send a request from your app or Postman. The list updates when the request finishes. History starts **off** and does not import earlier chats or CLI sessions.

## Navigate

| Key | Action |
| --- | --- |
| ↑ ↓ or j k | Move through requests or scroll a conversation |
| Enter or → | Open the selected request with timing, tokens, and saved messages |
| Tab | Switch between the list and usage by model |
| / then Enter | Find a prompt, reply, request ID, model or label |
| t | Show other requests for the open conversation label |
| r | Read the stored answer offline |
| d then y | Delete the open request and any saved text |
| Page Up, Page Down, Home, End | Move through longer lists and transcripts |
| Esc or ← | Return to the previous view or clear all filters from the list |
| c then o | Turn off recording and retain saved rows |
| q | Quit the viewer. The bridge continues running |

The viewer works offline. It reads SQLite directly. There is no history endpoint exposed to API clients. Set `NO_COLOR=1` for plain text. Piping the command prints a list instead of opening the interactive view.

## Choose what to save

| Command | New requests |
| --- | --- |
| `promptport history off` | No recording. This is the initial setting |
| `promptport history metrics` | Model, time, outcome, usage, request IDs and optional project and conversation labels |
| `promptport history on` | Everything in metrics plus normalized messages, prompt preview and final reply in plaintext |
| `promptport history default` | Remove the local override and follow `bridge.json` |
| `promptport history status` | Show the effective mode, database path, request count and retention limits |

A share never writes local history. Local function calls and their results save at most metrics, even in full mode.

The installed CLI saves the mode in `~/.promptport/history.mode`. Source commands use `.local/` for all history files. The change takes effect immediately for the server using that directory. The more restrictive setting at request start or completion applies. Full history can contain system instructions, previous turns, source passages and private data. Use non-sensitive labels even in metrics mode. Keep secrets out of requests.

Set optional headers on each request from your application. Use one conversation label for all turns of a chat. Each entry shows the messages your app sent for that request. Keep passing prior turns in the API request when you need context.

| Header | Example | Effect |
| --- | --- | --- |
| `X-PromptPort-Project` | `library-bot` | Filter by the app that sent the request |
| `X-PromptPort-Conversation` | `hours-17` | Group requests within that project |
| `X-PromptPort-History` | `off` | Skip this request entirely |
| `X-PromptPort-History` | `metrics` | Save at most the metrics for this request |

Labels accept 1–80 ASCII letters, digits, underscores, dots, colons and hyphens. Start with a letter, digit or underscore. Invalid labels are ignored. Clients cannot raise the bridge's recording level. **An explicit `"store": false` caps capture at metrics**, including in the Python examples and the Postman Responses example. Omit the field if you want text saved in full mode. `store: true` is unsupported.

For example, set full mode and run this with the installed PromptPort server running. This sends one live request using your plan.

```sh
printf 'Authorization: Bearer %s\n' "${BRIDGE_TOKEN:-$(promptport token)}" | \
  curl -N --noproxy '*' http://127.0.0.1:8787/v1/chat/completions \
  -H @- \
  -H "Content-Type: application/json" \
  -H "X-PromptPort-Project: library-bot" \
  -H "X-PromptPort-Conversation: hours-17" \
  -d '{"model":"claude","stream":true,"messages":[{"role":"user","content":"Suggest two short names for a library chatbot."}]}'
```

## Inspect, export and replay

Use the numeric ID from the list in place of `12`. Combine filters on `list`, `stats`, or the interactive browser.

```sh
promptport history list --limit 25 --offset 0
promptport history list --project library-bot --conversation hours-17
promptport history list --search "opening hours" --model claude
promptport history list --status error --days 7
promptport history stats --days 7
promptport history show 12
promptport history replay 12
promptport history stats --json
promptport history show 12 --json
```

`replay 12` prints the stored reply offline. Use `show` for the full exchange. JSON output includes raw saved content, so protect any exported files. Terminal display removes control sequences. List output includes a short preview when available.

**Only `--live` resends a saved prompt.** It consumes provider allowance and can create a new entry linked to the original. The CLI checks for the running bridge through its private control socket. It uses the current local token and verifies the selected provider against the running configuration. Use the same state directory as the server. It reconstructs the original route, messages, streaming setting and JSON mode. The CLI's default upstream model may have changed. Selecting another alias sends the saved content, including any retrieved passages, to that provider.

```sh
promptport history replay 12 --live
promptport history replay 12 --live --model codex
```

### Read the numbers

- The list shows completed attempts, newest start time first. Stages include time waiting for a worker, time from request arrival to the first streamed text and total duration including provider startup. A single response has no streaming first-text measurement. JSON mode waits for validation.
- Tokens come from CLI reports, including any provider overhead. Input plus output is the total. Cached and reasoning tokens are shown separately when available and are already included in those counts. Missing values show as a dash. Usage counts are not a bill.
- Status is `ok`, `incomplete` for a length limit, `cancelled`, or `error`. An error after streaming starts can have HTTP 200. Failed attempts keep a short error code. Full mode can retain their input, but partial failed output and raw provider diagnostics are discarded.
- Only authenticated, validated generation attempts qualify. Health checks, model listings, rejected inputs and invalid tokens are excluded. Storage failures do not cause a successful generation to be retried.

## Retention and deletion

The default configuration in [bridge.json](../bridge.json) keeps up to 2,000 requests for up to 30 days. To customize it, edit the `history` object, then restart the bridge. A local mode override takes precedence over the configured mode.

```json
{ "mode": "off", "retentionDays": 30, "maxEntries": 2000 }
```

Rows are pruned when the database opens or an entry is written. There is no scheduled cleanup while the application is closed. The database is created on first write at `~/.promptport/history.sqlite` with owner-only permissions. SQLite can create adjacent WAL and shared memory files. History is stored in **plaintext**. Keep it out of shared folders and check your backup settings.

```sh
promptport history delete 12 --yes
promptport history clear --yes
```

Deletion removes matching local records and transcripts. It cannot remove copies in backups, exports, other request transcripts, or provider systems. Turn recording off first to prevent new saves while clearing history.
