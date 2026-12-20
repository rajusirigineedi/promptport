import { readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";

export function connection() {
  const port = Number(process.env.BRIDGE_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid BRIDGE_PORT");
  const key = new URL("../.local/bridge.key", import.meta.url);
  const apiKey = process.env.BRIDGE_TOKEN ?? readFileSync(key, "utf8").trim();
  if (!apiKey) throw new Error("Missing PromptPort token");
  return { baseURL: `http://127.0.0.1:${port}/v1`, apiKey, model: process.argv[2] ?? "codex" };
}

// Treat model output as plain text, including when a control sequence spans chunks.
export function printable(text) {
  return stripVTControlCharacters(text).replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    "",
  );
}
