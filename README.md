# PromptPort

PromptPort gives your development app a local, OpenAI-compatible API for Codex CLI, Claude Code, Gemini CLI, Cursor Agent and GitHub Copilot CLI. Change the `model` field to switch providers. PromptPort runs the selected CLI with your existing sign-in and returns JSON or streams the reply as it arrives.

![Your local app sends a request to PromptPort, which runs the selected CLI and returns JSON or a stream of text.](https://raw.githubusercontent.com/rajusirigineedi/promptport/main/docs/request-flow.svg)

## Quick start

You'll need macOS or Linux, Node.js 22.14 or newer, npm and [one signed-in CLI](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#sign-in) on your `PATH`. PromptPort has [no runtime npm dependencies](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#why-does-packagejson-list-gemini-cli). Install only the provider CLIs you plan to use.

```sh
npm install -g promptport
promptport start
```

Leave the server running. In a second terminal, try a streaming request. Replace `copilot` with the model alias for your CLI.

```sh
printf 'Authorization: Bearer %s\n' "$(promptport token)" | \
  curl -sS -N --noproxy '*' http://127.0.0.1:8787/v1/chat/completions \
    -H @- -H 'Content-Type: application/json' \
    -d '{
      "model": "copilot",
      "stream": true,
      "messages": [{"role": "user", "content": "Give me three ideas for a weekend project."}]
    }'
```

The selected provider receives your prompt. Your account's usage limits and charges apply.

## Connect your app

Use these settings in your backend's OpenAI client or in [Postman](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#curl-and-postman).

| Setting | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:8787/v1` |
| API key | Run `promptport token` in a second terminal. On macOS, `promptport token \| pbcopy` copies it. |
| Model | `codex`, `claude`, `gemini`, `cursor` or `copilot` |

Both [Chat Completions and Responses](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#endpoints) support streaming. With [function calls](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#function-calls), your app decides whether to run the proposed function and sends the result back.

**Missing token or 401?** The installed CLI creates `~/.promptport/bridge.key` on first startup. If you started the server with `npm start` from the repository, run `npm run -s cli -- token` from that checkout to read its `.local/bridge.key`. [Switch between installations](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#switch-from-source-to-the-installed-cli)

Run `promptport up` to start in the background, `promptport status` to check it and `promptport stop` to stop it. [History](https://github.com/rajusirigineedi/promptport/blob/main/docs/history.md) is off by default. Enable timing and token counts with `promptport history metrics`.

## Hosted backends

A backend running on the same computer can use the local URL directly. For a hosted backend, [set up ngrok](https://ngrok.com/docs/start) and run a temporary share on your computer. It works independently of `promptport start`.

```sh
promptport share --model claude
```

Enter the printed HTTPS URL ending in `/v1`, the **temporary key** from the one-time setup link and the selected model in your hosted app. Keep your regular token local. A share supports model listing and Chat Completions for up to 12 generation requests or 30 minutes. Press Ctrl+C to end it early. [Other tunnels and limits](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#hosted-apps)

[Python](https://github.com/rajusirigineedi/promptport/blob/main/examples/rag.py) · [Node.js](https://github.com/rajusirigineedi/promptport/blob/main/examples/stream.mjs) · [API reference](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md) · [Run from source](https://github.com/rajusirigineedi/promptport/blob/main/docs/reference.md#run-from-source) · [Add a CLI](https://github.com/rajusirigineedi/promptport/blob/main/docs/extending.md) · [MIT License](https://github.com/rajusirigineedi/promptport/blob/main/LICENSE)
