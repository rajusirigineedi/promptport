import { BridgeError, bad } from "../core/errors.ts";
import type { Generation, Message, Route, Settings } from "../core/types.ts";

type Obj = Record<string, unknown>;
function object(value: unknown, at: string): Obj {
  if (!value || typeof value !== "object" || Array.isArray(value))
    bad(at, "Expected a JSON object.");
  return value as Obj;
}

function only(obj: Obj, fields: string[], path = "") {
  for (const key of Object.keys(obj)) {
    if (obj[key] != null && !fields.includes(key)) {
      const safe = /^[a-zA-Z_][a-zA-Z_0-9]{0,63}$/.test(key) ? key : "field";
      throw new BridgeError(
        400,
        "unsupported_parameter",
        "PromptPort does not support " + path + safe + ".",
        path + safe,
      );
    }
  }
}

function text(value: unknown, at: string) {
  if (typeof value !== "string" || !value.trim()) bad(at, "Expected nonempty text.");
  return value;
}

function content(value: unknown, at: string, route: Route) {
  if (!Array.isArray(value)) return text(value, at);
  if (value.length > 256) bad(at, "At most 256 content parts are supported.");
  const merged = value
    .map((part, i) => {
      const path = at + "[" + i + "]";
      const p = object(part, path);
      if (
        p.type !== "text" &&
        !(route === "responses" && (p.type === "input_text" || p.type === "output_text"))
      )
        bad(path + ".type", "Only text content is supported.");
      only(p, ["type", "text"], path + ".");
      if (typeof p.text !== "string") bad(path + ".text", "Expected text.");
      return p.text;
    })
    .join("");
  return text(merged, at);
}

function parseMessages(value: unknown, route: Route): Message[] {
  if (route === "responses" && typeof value === "string")
    return [{ role: "user", content: text(value, "input") }];
  const name = route === "chat" ? "messages" : "input";
  if (!Array.isArray(value) || !value.length || value.length > 512)
    bad(name, "Provide 1 to 512 text messages.");
  return value.map((v, i) => {
    const path = name + "[" + i + "]";
    const m = object(v, path);
    only(m, route === "chat" ? ["role", "content"] : ["role", "content", "type"], path + ".");
    if (m.type != null && m.type !== "message") bad(path + ".type", "Only messages are supported.");
    const { role } = m;
    if (role !== "user" && role !== "assistant" && role !== "system" && role !== "developer")
      bad(path + ".role", "Use user, assistant, system or developer roles.");
    return { role, content: content(m.content, path + ".content", route) };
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

export function decode(value: unknown, route: Route, settings: Settings): Generation {
  const r = object(value, "body");
  const common = ["model", "stream", "store", "tools", "tool_choice", "parallel_tool_calls"];
  const specific =
    route === "chat"
      ? ["messages", "n", "stream_options", "response_format"]
      : ["input", "instructions", "text", "background"];
  only(r, [...common, ...specific]);
  const model = text(r.model, "model");
  const target = lookup(settings, model);
  for (const key of ["store", "background", "parallel_tool_calls"]) {
    if (r[key] != null && r[key] !== false)
      bad(key, "This bridge is stateless and only supports text.");
  }
  if (r.tools != null && (!Array.isArray(r.tools) || r.tools.length))
    bad("tools", "Tool calling is unavailable.");
  if (r.tool_choice != null && r.tool_choice !== "none")
    bad("tool_choice", "Tool calling is unavailable.");
  if (r.n != null && r.n !== 1) bad("n", "Only one completion is supported.");
  if (r.stream != null && typeof r.stream !== "boolean") bad("stream", "Expected a boolean.");
  const messages = parseMessages(route === "chat" ? r.messages : r.input, route);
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
  return {
    model,
    target,
    noStore: r.store === false,
    stream: r.stream === true,
    includeUsage,
    json,
    messages,
  };
}
