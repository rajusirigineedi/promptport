import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { once } from "node:events";
import type { Result, Route, Usage } from "../core/types.ts";
import { interpret } from "./functions.ts";
import type { Request } from "./request.ts";
import type { BridgeError } from "../core/errors.ts";

export function sendJSON(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function chatUsage(u?: Usage) {
  if (!u) return undefined;
  return {
    prompt_tokens: u.input,
    completion_tokens: u.output,
    total_tokens: u.input + u.output,
    prompt_tokens_details: { cached_tokens: u.cached ?? 0 },
    completion_tokens_details: { reasoning_tokens: u.reasoning ?? 0 },
  };
}
function responseUsage(u?: Usage) {
  if (!u) return null;
  return {
    input_tokens: u.input,
    output_tokens: u.output,
    total_tokens: u.input + u.output,
    input_tokens_details: { cached_tokens: u.cached ?? 0 },
    output_tokens_details: { reasoning_tokens: u.reasoning ?? 0 },
  };
}

const seconds = () => Math.floor(Date.now() / 1000);
const uid = () => randomUUID().replaceAll("-", "");

// Delay SSE headers until the first delta so startup/auth errors retain HTTP status.
export function output(
  route: Route,
  r: Request,
  res: ServerResponse,
  signal: AbortSignal,
  onSent?: () => void,
) {
  const id = (route === "chat" ? "chatcmpl-" : "resp_") + uid();
  const created = seconds();
  const itemId = "msg_" + uid();
  let sequence = 0;
  const base = { id, model: r.model, created };
  const ref = { item_id: itemId, output_index: 0, content_index: 0 };
  const part = (text: string) => ({ type: "output_text", text, annotations: [], logprobs: [] });
  const item = (status: string, body?: string) => ({
    id: itemId,
    type: "message",
    role: "assistant",
    status,
    content: body === undefined ? [] : [part(body)],
  });
  const response = (result?: Result) => {
    const status = !result
      ? "in_progress"
      : result.finish === "length"
        ? "incomplete"
        : "completed";
    return {
      id,
      model: r.model,
      object: "response",
      created_at: created,
      completed_at: result ? seconds() : null,
      status,
      error: null,
      access_programs: null,
      incomplete_details: status === "incomplete" ? { reason: "max_output_tokens" } : null,
      output: result ? [item(status, result.text)] : [],
      usage: responseUsage(result?.usage),
      instructions: null,
      metadata: {},
      parallel_tool_calls: false,
      store: false,
      temperature: null,
      top_p: null,
      tools: [],
      tool_choice: "none",
      text: { format: { type: r.json ? "json_object" : "text" } },
    };
  };
  const chunk = (delta: object, finish_reason: string | null = null) => ({
    ...base,
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta, finish_reason, logprobs: null }],
    ...(r.includeUsage ? { usage: null } : {}),
  });
  async function write(line: string) {
    signal.throwIfAborted();
    if (!res.write(line)) await once(res, "drain", { signal });
  }
  const data = (value: unknown) => write("data: " + JSON.stringify(value) + "\n\n");
  const event = (type: string, body: object) =>
    write(
      "event: " +
        type +
        "\ndata: " +
        JSON.stringify({ type, sequence_number: sequence++, ...body }) +
        "\n\n",
    );
  async function begin() {
    res.socket?.setNoDelay(true);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "X-Accel-Buffering": "no",
      "Cache-Control": "no-store, no-transform",
    });
    if (route === "chat") return data(chunk({ role: "assistant", content: "" }));
    await event("response.created", { response: response() });
    await event("response.in_progress", { response: response() });
    await event("response.output_item.added", { output_index: 0, item: item("in_progress") });
    await event("response.content_part.added", { ...ref, part: part("") });
  }

  return {
    async delta(text: string) {
      if (!r.stream || r.functions) return;
      if (!res.headersSent) await begin();
      if (route === "chat") await data(chunk({ content: text }));
      else await event("response.output_text.delta", { ...ref, delta: text, logprobs: [] });
      if (text) onSent?.();
    },
    async finish(result: Result) {
      signal.throwIfAborted();
      const proposal = r.functions ? interpret(r.functions, result) : undefined;
      const finish = proposal?.tool_calls ? "tool_calls" : result.finish;
      if (!r.stream) {
        const chat = {
          ...base,
          object: "chat.completion",
          choices: [
            {
              index: 0,
              finish_reason: finish,
              message: proposal ?? { role: "assistant", content: result.text, refusal: null },
              logprobs: null,
            },
          ],
          usage: chatUsage(result.usage),
        };
        sendJSON(res, 200, route === "chat" ? chat : response(result));
        return;
      }
      if (!res.headersSent) await begin();
      if (route === "chat") {
        if (proposal?.tool_calls) {
          const tool_calls = proposal.tool_calls.map((call, index) => ({ index, ...call }));
          await data(chunk({ tool_calls }));
        } else if (proposal) {
          await data(chunk({ content: proposal.content }));
        }
        if (proposal) onSent?.();
        await data(chunk({}, finish));
        if (r.includeUsage && result.usage)
          await data({
            ...base,
            object: "chat.completion.chunk",
            choices: [],
            usage: chatUsage(result.usage),
          });
        await write("data: [DONE]\n\n");
      } else {
        const final = response(result);
        await event("response.output_text.done", { ...ref, text: result.text, logprobs: [] });
        await event("response.content_part.done", { ...ref, part: part(result.text) });
        await event("response.output_item.done", { output_index: 0, item: final.output[0] });
        await event("response." + final.status, { response: final });
      }
      res.end();
    },
    fail(error: BridgeError) {
      // A failed stream must never look like a successful truncated completion.
      if (route === "chat") res.end("data: " + JSON.stringify({ error: error.payload() }) + "\n\n");
      else
        res.end(
          "event: error\ndata: " +
            JSON.stringify({ ...error.payload(), type: "error", sequence_number: sequence++ }) +
            "\n\n",
        );
    },
  };
}
