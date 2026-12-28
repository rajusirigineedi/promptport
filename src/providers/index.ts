import type { Provider } from "../core/types.ts";
import { claude } from "./claude.ts";
import { codex } from "./codex.ts";
import { copilot } from "./copilot.ts";
import { cursor } from "./cursor.ts";
import { gemini } from "./gemini.ts";

export function registry(adapters: Provider[]) {
  const result = new Map<string, Provider>();
  for (const provider of adapters) {
    if (!/^[a-z][a-z0-9_]*$/.test(provider.id) || result.has(provider.id))
      throw new Error("Invalid or duplicate provider ID: " + provider.id);
    result.set(provider.id, provider);
  }
  return result;
}

export const providers = registry([codex, claude, gemini, cursor, copilot]);
