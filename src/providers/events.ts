import { malformed } from "../core/errors.ts";
import type { Usage } from "../core/types.ts";

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) malformed();
  return value as Record<string, unknown>;
}

export function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function usage(
  input: unknown,
  output: unknown,
  cached?: unknown,
  reasoning?: unknown,
): Usage | undefined {
  const i = count(input),
    o = count(output);
  if (i === undefined || o === undefined) return undefined;
  return { input: i, output: o, cached: count(cached), reasoning: count(reasoning) };
}
