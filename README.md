# PromptPort

Use Codex, Claude Code or Gemini CLI from your local app through an OpenAI-compatible text API.

I could ask Claude a question in my terminal, but asking the same question from a Python chatbot on the same laptop meant setting up a separate API key. I built PromptPort so I could test retrieval and watch replies stream into my own chat window using the CLI accounts I already pay for.

![Your local dev app sends an HTTP request to PromptPort. PromptPort runs one of Codex CLI, Claude Code CLI or Gemini CLI and returns JSON or a stream of text.](docs/request-flow.svg)

Point the OpenAI SDK at `http://127.0.0.1:8787/v1`. The `model` field picks one CLI per request. Change `"codex"` to `"claude"` to try the same prompt with Claude Code.

PromptPort runs on your machine. The CLI sends your prompt to its provider, so your account's usage limits and charges still apply. Keep the bridge private and check your provider's [usage rules](docs/reference.md#privacy-and-account-usage).

## Get your first reply

You'll need macOS or Linux, Node.js 22.14 or newer, npm and one signed-in CLI. Open a terminal in the project folder, the one with `package.json`.

```sh
npm ci --ignore-scripts
npm run doctor
```

`doctor` checks each CLI without sending a prompt. If Codex shows `available` and Gemini reports a login error, you can go ahead with Codex. If you still need to sign in, choose one CLI below and run the check again.

| Model | CLI | Sign in |
| --- | --- | --- |
| `codex` | [Codex CLI](https://developers.openai.com/codex/cli/) | Run `codex login` and choose ChatGPT. |
| `claude` | [Claude Code](https://code.claude.com/docs/en/quickstart) | Run `claude auth login` with your Claude account. |
| `gemini` | [Gemini CLI](https://geminicli.com/docs/get-started/authentication/) | Run `npm exec --offline -- gemini` and select an eligible Google account. [Google ended consumer CLI access](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals) for individual, AI Pro and AI Ultra accounts. |

Start PromptPort in the background and send your first request. Replace `codex` with `claude` or `gemini` if that's the CLI you use.

```sh
npm run up
node examples/chat.mjs codex
```

The [example](examples/chat.mjs) gives the model a library's Friday hours and asks when it closes. The answer should be **6 pm**. To try a longer reply and see how long the first text takes, run `node examples/stream.mjs codex`.

## Connect your app

On first start, PromptPort creates a private token in `.local/bridge.key`. That's what goes in your SDK's API key field. The CLI handles the provider login.

Run this in the PromptPort folder, then start your backend from the same shell. If you supplied your own `BRIDGE_TOKEN` at startup, keep that value and set only `BRIDGE_URL`.

```sh
export BRIDGE_URL="http://127.0.0.1:8787/v1"
export BRIDGE_TOKEN="$(cat .local/bridge.key)"
```

Keep the token out of browser code and source control. Anyone with the token and access to your bridge can use your provider allowance.

### curl and Postman

```sh
curl -N "$BRIDGE_URL/chat/completions" \
  -H "Authorization: Bearer $BRIDGE_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "codex",
    "stream": true,
    "messages": [
      {"role": "user", "content": "Write a two-line reminder to return a library book."}
    ]
  }'
```

`-N` lets curl print each event as it arrives. You'll see `data:` lines ending in `[DONE]`. Omit `stream` to get one JSON response.

For Postman, import the [collection](examples/PromptPort.postman_collection.json). Set `bridge_token` in a private local environment and choose a `model` in the collection variables. On macOS, `printf '%s' "$BRIDGE_TOKEN" | pbcopy` copies the token without a trailing newline.

### Python

Install the SDK with `python3 -m pip install openai` in your app's virtual environment. This example streams a Chat Completions reply.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url=os.environ["BRIDGE_URL"],
    api_key=os.environ["BRIDGE_TOKEN"],
    max_retries=0,
    timeout=130,
)

stream = client.chat.completions.create(
    model="codex",
    messages=[{"role": "user", "content": "Suggest two follow-up questions for a library bot."}],
    stream=True,
)
for chunk in stream:
    if chunk.choices and chunk.choices[0].delta.content:
        print(chunk.choices[0].delta.content, end="", flush=True)
print()
```

### Node.js

Install `openai` in your app with `npm install openai`. Save this as `ask.mjs` and run `node ask.mjs` to get a single reply through the Responses API.

```js
import OpenAI from "openai";

const { BRIDGE_URL, BRIDGE_TOKEN } = process.env;
if (!BRIDGE_URL || !BRIDGE_TOKEN) throw new Error("Set BRIDGE_URL and BRIDGE_TOKEN first.");

const client = new OpenAI({
  baseURL: BRIDGE_URL,
  apiKey: BRIDGE_TOKEN,
  maxRetries: 0,
  timeout: 130_000,
});

const reply = await client.responses.create({
  model: "codex",
  input: "The library closes at 6 pm on Fridays. Can I visit at 6:30 pm on Friday?",
});
console.log(reply.output_text);
```

For a chat UI, see the complete streaming examples in [Node.js](examples/stream.mjs) and [Python](examples/stream.py). Both measure time to first text and check that the stream finished.

## What to expect when testing

PromptPort forwards text as the CLI emits it. A CLI can take a few seconds to start, and sometimes it sends the whole answer in one chunk. If you ask for `json_object`, PromptPort waits for the full object so it can validate the JSON.

Every request starts a fresh CLI process. Send the earlier turns you want the model to see. For a RAG bot, keep search and embeddings in your app and include the retrieved passages with the question. [The Python RAG example](examples/rag.py) shows where to put them.

Both `/v1/chat/completions` and `/v1/responses` support text. Omit tools, images, `temperature`, `max_tokens` and `previous_response_id`. The CLI can add instructions that affect the answer, so test against your production API with its own credentials and model name before shipping.

## Inspect a run

History is **off by default**. Run `npm run history -- demo` to explore sample conversations offline. To start recording your own requests, open the viewer in a second terminal in the PromptPort folder.

```sh
npm run history
```

Press **c**, then **m** to record timings and token counts, or **f** to save conversations too. Send a request from your app. When it finishes, press **Enter** to inspect it, **/** to search, or **Tab** to compare models. Press **q** to leave the viewer. The bridge keeps running.

Full history saves plaintext in `.local/history.sqlite`, including any passages you send. By default, PromptPort keeps up to 2,000 requests for 30 days. Use `store: false` to limit a request to metrics or `X-PromptPort-History: off` to skip it entirely. The [history guide](docs/history.md) covers filters, replay and deletion.

## Run and maintain PromptPort

| Task | Command |
| --- | --- |
| Start in the foreground to see errors | `npm start` |
| Check the background process | `npm run status` |
| Stop the bridge and cancel active requests | `npm stop` |
| Run the tests without a provider login | `npm test` |
| Type-check and run the tests | `npm run check` |

See the [API and configuration reference](docs/reference.md) for model aliases, ports and [troubleshooting](docs/reference.md#troubleshooting). To add another CLI, start with the [adapter guide](docs/extending.md) and [example provider](examples/new-provider.ts).
