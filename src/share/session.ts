import { randomBytes } from "node:crypto";
import { BridgeError } from "../core/errors.ts";
import type { Settings } from "../core/types.ts";

export const requestLimit = 12;
export const lifetime = 30 * 60_000;

// A share has its own credential, queue and deadline. An empty host keeps the
// listener locked while the tunnel is starting and during shutdown.
export class Session {
  host = "";
  readonly key = "ppt_test_" + randomBytes(32).toString("base64url");
  readonly expires = Date.now() + lifetime;
  private remaining = requestLimit;

  checkExpiry() {
    if (Date.now() >= this.expires)
      throw new BridgeError(401, "session_expired", "This share has expired.");
  }

  reserve() {
    // A slow upload can finish after expiry. Check again before dispatch.
    this.checkExpiry();
    if (this.remaining === 0)
      throw new BridgeError(429, "session_limit", "This share has used all its requests.");
    this.remaining--;
  }
}

export function restricted(config: Settings, alias: string, port: number): Settings {
  const target = config.models.get(alias);
  if (!target) throw new Error("Unknown share model. Choose a configured alias.");
  return {
    ...config,
    port,
    models: new Map([[alias, target]]),
    history: { ...config.history, mode: "off" },
    maxConcurrent: 1,
    maxQueued: Math.min(1, config.maxQueued),
    timeoutMs: Math.min(75_000, config.timeoutMs),
    maxRequestBytes: Math.min(192 * 1024, config.maxRequestBytes),
    maxOutputBytes: Math.min(2 * 1024 * 1024, config.maxOutputBytes),
  };
}
