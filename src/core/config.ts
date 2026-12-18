import { randomBytes } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync, statSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { Provider, Settings, Target } from "./types.ts";

function object(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error(what + " must be an object.");
  return value as Record<string, unknown>;
}

function number(value: unknown, name: string, min: number, max: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error(name + " must be an integer between " + min + " and " + max + ".");
  return value;
}

export function settings(registry: ReadonlyMap<string, Provider>): Settings {
  const raw = object(
    JSON.parse(readFileSync(process.env.BRIDGE_CONFIG || "bridge.json", "utf8")),
    "Configuration",
  );
  const keys = [
    "port",
    "timeoutMs",
    "maxConcurrent",
    "maxQueued",
    "maxRequestBytes",
    "maxOutputBytes",
    "models",
    "history",
  ];
  for (const name of Object.keys(raw))
    if (!keys.includes(name)) throw new Error("Unrecognized setting: " + name);
  const models = new Map<string, Target>();
  for (const [alias, config] of Object.entries(object(raw.models, "models"))) {
    const item = object(config, alias);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(alias))
      throw new Error("Invalid model alias: " + alias);
    if (Object.keys(item).some((k) => !["provider", "model"].includes(k)))
      throw new Error("Unknown setting for " + alias);
    if (typeof item.provider !== "string" || !registry.has(item.provider))
      throw new Error("Unknown provider for " + alias);
    if (
      item.model !== undefined &&
      (typeof item.model !== "string" || !/^[\w][\w.:/-]{0,191}$/.test(item.model))
    )
      throw new Error("Invalid upstream model for " + alias);
    models.set(alias, { provider: item.provider, model: item.model });
  }
  if (!models.size) throw new Error("Configure at least one model.");
  const history = object(raw.history === undefined ? {} : raw.history, "history");
  for (const key of Object.keys(history)) {
    if (!["mode", "retentionDays", "maxEntries"].includes(key))
      throw new Error("Unknown history setting: " + key);
  }
  const mode = history.mode === undefined ? "off" : history.mode;
  if (mode !== "off" && mode !== "metrics" && mode !== "full")
    throw new Error("history.mode must be off, metrics, or full.");
  const { retentionDays = 30, maxEntries = 2000 } = history;
  return {
    history: {
      mode,
      retentionDays: number(retentionDays, "history.retentionDays", 1, 3650),
      maxEntries: number(maxEntries, "history.maxEntries", 1, 100000),
    },
    port: number(
      process.env.BRIDGE_PORT === undefined ? raw.port : Number(process.env.BRIDGE_PORT),
      "port",
      1,
      65535,
    ),
    timeoutMs: number(raw.timeoutMs, "timeoutMs", 1000, 900000),
    maxConcurrent: number(raw.maxConcurrent, "maxConcurrent", 1, 16),
    maxQueued: number(raw.maxQueued, "maxQueued", 0, 64),
    maxRequestBytes: number(raw.maxRequestBytes, "maxRequestBytes", 1024, 8 * 1024 * 1024),
    maxOutputBytes: number(raw.maxOutputBytes, "maxOutputBytes", 1024, 32 * 1024 * 1024),
    models,
  };
}

export function privateDirectory() {
  const dir = resolve(".local");
  mkdirSync(dir, { mode: 0o700, recursive: true });
  if (realpathSync(dir) !== dir || statSync(dir).mode & 0o077)
    throw new Error("Use a private .local directory (mode 700).");
  return dir;
}

export function token() {
  let value = process.env.BRIDGE_TOKEN;
  if (value === undefined) {
    const dir = privateDirectory();
    const file = resolve(dir, "bridge.key");
    try {
      writeFileSync(file, randomBytes(32).toString("base64url") + "\n", {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    if (realpathSync(file) !== file || !statSync(file).isFile() || statSync(file).mode & 0o077)
      throw new Error("Use a private .local/bridge.key (mode 600).");
    value = readFileSync(file, "utf8").trim();
  }
  if (!/^[a-zA-Z0-9._~+\/-]{16,256}$/.test(value))
    throw new Error("Use a 16–256 character URL-safe BRIDGE_TOKEN.");
  return value;
}
