import { BridgeError, bad } from "../core/errors.ts";
import type { Generation, Message, Route, Settings } from "../core/types.ts";
import { isObject, messageList, object, only, text, textMessage } from "./fields.ts";
import { plan, type FunctionPlan } from "./functions.ts";

export interface Request extends Generation {
  functions?: FunctionPlan;
}

function parseMessages(value: unknown, route: Route): Message[] {
  if (route === "responses" && typeof value === "string")
    return [{ role: "user", content: text(value, "input") }];
  const name = route === "chat" ? "messages" : "input";
  return messageList(value, name).map((v, i) => {
    const path = name + "[" + i + "]";
    return textMessage(object(v, path), path, route);
  });
}

export function lookup(settings: Settings, id: string) {
  const target = settings.models.get(id);
  if (!target)
    throw new BridgeError(
      404,
      "model_not_found",
      "Unknown model. See GET /v1/models for configured aliases.",
      "model",
    );
  return target;
}

export function decode(value: unknown, route: Route, settings: Settings, shared = false): Request {
  const r = object(value, "body");
  const common = ["model", "stream", "store", "tools", "tool_choice", "parallel_tool_calls"];
  const specific =
    route === "chat"
      ? ["messages", "n", "stream_options", "response_format"]
      : ["input", "instructions", "text", "background"];
  if (r.tools != null && !Array.isArray(r.tools)) bad("tools", "Expected an array of functions.");
  const hasFunctions =
    route === "chat" &&
    ((Array.isArray(r.tools) && r.tools.length > 0) ||
      (Array.isArray(r.messages) &&
        r.messages.some((m) => isObject(m) && (m.role === "tool" || m.tool_calls != null))));
  // Some chat clients always attach sampling hints. The CLI controls sampling.
  if (hasFunctions || (shared && route === "chat")) {
    for (const name of ["temperature", "top_p", "max_tokens", "max_completion_tokens"]) {
      if (r[name] != null && !Number.isFinite(r[name])) bad(name, "Expected a number.");
      specific.push(name);
    }
  }
  only(r, [...common, ...specific]);
  const model = text(r.model, "model");
  const target = lookup(settings, model);
  for (const key of ["store", "background"]) {
    if (r[key] != null && r[key] !== false) bad(key, "Only false is supported.");
  }
  if (r.parallel_tool_calls != null && typeof r.parallel_tool_calls !== "boolean")
    bad("parallel_tool_calls", "Expected a boolean.");
  if (!hasFunctions) {
    if (Array.isArray(r.tools) && r.tools.length)
      bad("tools", "Use Chat Completions for functions.");
    if (r.parallel_tool_calls || (r.tool_choice != null && r.tool_choice !== "none"))
      bad("tool_choice", "Include function definitions on Chat Completions.");
  }
  if (r.n != null && r.n !== 1) bad("n", "Only one completion is supported.");
  if (r.stream != null && typeof r.stream !== "boolean") bad("stream", "Expected a boolean.");
  const functions = hasFunctions ? plan(r) : undefined;
  const messages =
    functions?.messages ?? parseMessages(route === "chat" ? r.messages : r.input, route);
  if (r.instructions != null)
    messages.unshift({ role: "developer", content: text(r.instructions, "instructions") });
  let includeUsage = false;
  if (r.stream_options != null) {
    const o = object(r.stream_options, "stream_options");
    only(o, ["include_usage"], "stream_options.");
    if (!r.stream || (o.include_usage != null && typeof o.include_usage !== "boolean"))
      bad("stream_options", "Use include_usage with stream set to true.");
    includeUsage = o.include_usage === true;
  }
  let format = r.response_format;
  if (r.text != null) {
    const t = object(r.text, "text");
    only(t, ["format"], "text.");
    format = t.format;
  }
  let json = false;
  if (format != null) {
    const key = route === "chat" ? "response_format" : "text.format";
    const f = object(format, key);
    only(f, ["type"], key + ".");
    if (f.type !== "text" && f.type !== "json_object")
      bad(key, "Only text and json_object are supported.");
    json = f.type === "json_object";
  }
  if (functions && json) bad("response_format", "Use text format with functions.");
  return {
    functions,
    model,
    target,
    noStore: !!functions || r.store === false,
    stream: r.stream === true,
    includeUsage,
    json: !!functions || json,
    messages,
  };
}
