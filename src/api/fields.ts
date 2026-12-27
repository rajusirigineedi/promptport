import { BridgeError, bad } from "../core/errors.ts";
import type { Message, Route } from "../core/types.ts";

export type Obj = Record<string, unknown>;
export function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function object(value: unknown, at: string): Obj {
  if (!isObject(value)) bad(at, "Expected a JSON object.");
  return value;
}

export function only(obj: Obj, fields: string[], path = "") {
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

export function text(value: unknown, at: string) {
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

export function messageList(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value) || !value.length || value.length > 512)
    bad(name, "Provide 1 to 512 messages.");
  return value;
}

export function textMessage(m: Obj, path: string, route: Route): Message {
  only(m, route === "chat" ? ["role", "content", "name"] : ["role", "content", "type"], path + ".");
  if (m.name != null && typeof m.name !== "string") bad(path + ".name", "Expected a name.");
  if (m.type != null && m.type !== "message") bad(path + ".type", "Only messages are supported.");
  const { role } = m;
  if (role !== "user" && role !== "assistant" && role !== "system" && role !== "developer")
    bad(path + ".role", "Use user, assistant, system or developer roles.");
  return { role, content: content(m.content, path + ".content", route) };
}
