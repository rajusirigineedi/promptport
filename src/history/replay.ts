import { request, type IncomingMessage } from "node:http";
import { json } from "node:stream/consumers";
import { command } from "../control.ts";
import { token } from "../core/config.ts";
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

// A direct, one-shot connection does not follow redirects or inherit a
// global proxy. Replay only to the bridge running in this project folder.
function post(
  port: number,
  path: string,
  headers: Record<string, string>,
  body: object,
  timeout: number,
) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        agent: false,
        headers,
        signal: AbortSignal.timeout(timeout),
      },
      resolve,
    );
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
}

export async function live(row: Detail, config: Settings, alias?: string) {
  const model = alias ?? row.model;
  const target = config.models.get(model);
  if (!target) throw new Error("Model alias unavailable. Specify --model with a configured alias.");
  if (!alias && target.provider !== row.provider)
    throw new Error("Provider changed. Select the destination explicitly with --model.");
  const body = replayBody(row, model);
  await command(config.port, "status");
  const headers: Record<string, string> = {
    authorization: "Bearer " + token({ create: false }),
    "x-promptport-expected-provider": target.provider,
    "content-type": "application/json",
    "x-promptport-replay-of": String(row.id),
  };
  if (row.project) headers["x-promptport-project"] = row.project;
  if (row.conversation) headers["x-promptport-conversation"] = row.conversation;
  const path = row.route === "chat" ? "chat/completions" : "responses";
  const response = await post(
    config.port,
    "/v1/" + path,
    headers,
    body,
    config.timeoutMs + 10000,
  ).catch(() => {
    throw new Error("PromptPort did not respond. Check the status command before retrying.");
  });
  try {
    if (response.statusCode !== 200) {
      const error = (await json(response).catch(() => ({}))) as { error?: { code?: string } };
      throw new Error(`Replay returned ${response.statusCode} ${clean(error.error?.code ?? "")}`);
    }
    if (row.stream) await printStream(response);
    else await printAnswer(response, row.route);
  } finally {
    response.destroy();
  }
}

async function printAnswer(response: IncomingMessage, route: Detail["route"]) {
  const data = (await json(response)) as {
    choices?: { message: { content: string }; finish_reason: string }[];
    output?: { content: { text: string }[] }[];
    status?: string;
  };
  const text = data.choices?.[0]?.message.content ?? data.output?.[0]?.content[0]?.text;
  if (!text) throw new Error("The replay did not return text.");
  console.log(clean(text));
  const done =
    route === "chat" ? data.choices?.[0]?.finish_reason === "stop" : data.status === "completed";
  if (!done) throw new Error("Replay incomplete. Check the saved request status before retrying.");
}

async function printStream(response: IncomingMessage) {
  let tail = "",
    finished = false,
    stopped = false;
  for await (const chunk of response.setEncoding("utf8")) {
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
  if (!finished)
    throw new Error("Replay incomplete. Check the saved request status before retrying.");
}
