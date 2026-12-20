import type { IncomingHttpHeaders } from "node:http";
import type { Generation, Result, Route, HistoryMode } from "../core/types.ts";
import type { BridgeError } from "../core/errors.ts";
import type { History } from "./store.ts";

function label(value: unknown, key: string) {
  return typeof value === "string" && /^[\w][\w.:-]{0,79}$/.test(value) && !value.includes(key)
    ? value
    : null;
}

function least(a: HistoryMode, b: HistoryMode): HistoryMode {
  if (a === "off" || b === "off") return "off";
  return a === "metrics" || b === "metrics" ? "metrics" : "full";
}

function outcome(result?: Result, error?: BridgeError) {
  if (!error) return result?.finish === "length" ? "incomplete" : "ok";
  return error.status === 499 || error.code === "shutdown" ? "cancelled" : "error";
}

function warn() {
  // Disk or permissions failures must not turn a completed generation into
  // an HTTP error, trigger an SDK retry, or expose the contents of a request.
  console.error("History unavailable. Check local file permissions and disk space.");
}

interface Context {
  history: History;
  route: Route;
  request: Generation;
  headers: IncomingHttpHeaders;
  requestId: string;
  key: string;
  started: number;
  clock: number;
}

// Capture only authenticated, validated generation requests. Headers, raw
// transport bodies, tool events and provider diagnostics never enter SQLite.
export function startRecord(ctx: Context) {
  const { history, headers, request, key } = ctx;
  const preference = headers["x-promptport-history"];
  if (preference !== undefined && preference !== "metrics" && preference !== "full") return;
  let mode: HistoryMode;
  try {
    mode = least(history.mode(), preference === "metrics" || request.noStore ? "metrics" : "full");
  } catch {
    warn();
    return;
  }
  if (mode === "off") return;
  const elapsed = () => Math.max(0, Math.round(performance.now() - ctx.clock));
  const replayOf = Number(headers["x-promptport-replay-of"]);
  let queueMs: number | null = null;
  let firstMs: number | null = null;
  let chunks = 0;
  return {
    onStart(wait: number) {
      queueMs = wait;
    },
    sent() {
      firstMs ??= elapsed();
      chunks++;
    },
    finish(result?: Result, error?: BridgeError, http?: number) {
      const durationMs = elapsed();
      try {
        // Recheck consent if the mode changed while the CLI was running.
        const finalMode = least(mode, history.mode());
        if (finalMode === "off") return;
        const full = finalMode === "full" && !result?.text.includes(key);
        const u = result?.usage;
        history.append({
          requestId: ctx.requestId,
          started: ctx.started,
          route: ctx.route,
          provider: request.target.provider,
          model: request.model,
          upstream: label(result?.upstream, key) ?? request.target.model ?? null,
          project: label(headers["x-promptport-project"], key),
          conversation: label(headers["x-promptport-conversation"], key),
          replayOf: Number.isSafeInteger(replayOf) && replayOf > 0 ? replayOf : null,
          stream: Number(request.stream),
          json: Number(request.json),
          includeUsage: Number(request.includeUsage),
          status: outcome(result, error),
          http: http ?? error?.status ?? 200,
          code: error?.code ?? null,
          chunks,
          firstMs,
          queueMs,
          durationMs,
          input: u?.input ?? null,
          output: u?.output ?? null,
          cached: u?.cached ?? null,
          reasoning: u?.reasoning ?? null,
          messages: full ? request.messages : null,
          reply: full && !error ? (result?.text ?? null) : null,
        });
      } catch {
        warn();
      }
    },
  };
}
