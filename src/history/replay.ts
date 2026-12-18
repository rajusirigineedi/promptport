import type { Settings } from "../core/types.ts";
import type { Detail } from "./store.ts";
import { clean } from "./view.ts";

// Rebuild a text request from the normalized messages. Never replay an
// original URL, credential, arbitrary header or CLI argument.
export function replayBody(row: Detail, model: string) {
  if (!row.messages) throw new Error("This request has no saved messages.");
  const format = row.json ? { type: "json_object" } : undefined;
  const base = { model, stream: !!row.stream };
  return row.route === "chat"
    ? {
        ...base,
        messages: row.messages,
        response_format: format,
        stream_options: row.includeUsage && row.stream ? { include_usage: true } : undefined,
      }
    : { ...base, input: row.messages, text: format ? { format } : undefined };
}

export async function live(row: Detail, config: Settings, token: string, alias?: string) {
  const model = alias ?? row.model;
  const target = config.models.get(model);
  if (!target) throw new Error("Model alias unavailable. Specify --model with a configured alias.");
  if (!alias && target.provider !== row.provider)
    throw new Error("Provider changed. Select the destination explicitly with --model.");
  const body = replayBody(row, model);
  const headers: Record<string, string> = {
    authorization: "Bearer " + token,
    "content-type": "application/json",
    "x-promptport-replay-of": String(row.id),
  };
  if (row.project) headers["x-promptport-project"] = row.project;
  if (row.conversation) headers["x-promptport-conversation"] = row.conversation;
  const path = row.route === "chat" ? "chat/completions" : "responses";
  const signal = AbortSignal.timeout(config.timeoutMs + 10000);
  const res = await fetch("http://127.0.0.1:" + config.port + "/v1/" + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal,
    redirect: "error",
  }).catch(() => {
    throw new Error("PromptPort did not respond. Check npm run status before retrying.");
  });
  if (!res.ok) {
    const error = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
    throw new Error("Replay returned " + res.status + " " + clean(error.error?.code ?? ""));
  }
  if (!row.stream) {
    const data = (await res.json()) as {
      choices?: { message: { content: string }; finish_reason: string }[];
      output?: { content: { text: string }[] }[];
      status?: string;
    };
    const text = data.choices?.[0]?.message.content ?? data.output?.[0]?.content[0]?.text;
    if (!text) throw new Error("The replay did not return text.");
    console.log(clean(text));
    if (
      (data.choices?.[0]?.finish_reason ?? data.status) ===
      (row.route === "chat" ? "stop" : "completed")
    )
      return;
  } else if (res.body) {
    let tail = "",
      finished = false,
      stopped = false;
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      const lines = (tail + chunk).split("\n");
      tail = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") {
          finished = stopped;
          continue;
        }
        const e = JSON.parse(data);
        if (e.error || e.type === "error") throw new Error("Replay failed. Discard partial text.");
        if (e.type === "response.completed") finished = true;
        if (e.choices?.[0]?.finish_reason === "stop") stopped = true;
        const delta =
          e.type === "response.output_text.delta" ? e.delta : e.choices?.[0]?.delta.content;
        if (typeof delta === "string") process.stdout.write(clean(delta));
      }
    }
    process.stdout.write("\n");
    if (finished) return;
  }
  throw new Error("Replay incomplete. Check the saved request status before retrying.");
}
