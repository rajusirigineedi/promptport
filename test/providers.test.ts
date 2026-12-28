import test from "node:test";
import assert from "node:assert/strict";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import { gemini } from "../src/providers/gemini.ts";
import { cursor } from "../src/providers/cursor.ts";
import { copilot } from "../src/providers/copilot.ts";
import { providers, registry } from "../src/providers/index.ts";
import { Queue } from "../src/core/queue.ts";
import { BridgeError } from "../src/core/errors.ts";
import { executable } from "../src/core/process.ts";
import type { Provider } from "../src/core/types.ts";

test("registry rejects duplicate provider IDs and missing executables fail locally", () => {
  assert.throws(() => registry([codex, codex]), /duplicate/);
  assert.throws(() => executable({ ...codex, id: "missing", binary: "no-such-bridge-cli-782" }), {
    code: "cli_unavailable",
  });
});

test("clients using a paid API key fail the subscription preflight", async () => {
  await assert.rejects(
    codex.check!(async () => "Logged in using an API key"),
    { code: "provider_auth_required" },
  );
  await assert.rejects(
    cursor.check!(async () => "Not logged in as anybody"),
    { code: "provider_auth_required" },
  );
  assert.throws(
    () => cursor.decoder().push({ type: "system", subtype: "init", apiKeySource: "api_key" }),
    { code: "provider_auth_required" },
  );
  assert.throws(
    () => copilot.decoder().push({ type: "model.call_final_result", data: { isByok: true } }),
    { code: "provider_auth_required" },
  );
  await assert.rejects(
    claude.check!(async () =>
      JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" }),
    ),
    { code: "provider_auth_required" },
  );
});

test("all adapters keep prompts out of argv, require success and isolate state", () => {
  for (const p of providers.values()) {
    const req = p.launch("secret input", "my-model");
    assert.equal(req.input, "secret input");
    assert.ok(!req.args.join(" ").includes("secret input"));
    assert.ok(req.args.includes("my-model"));
    assert.throws(() => p.decoder().finish(), { code: "invalid_cli_output" });
  }
});

test("unexpected agent activity and tool events abort each stream", () => {
  const events: [Provider, unknown][] = [
    [claude, { type: "system", subtype: "init", tools: ["Read"] }],
    [
      claude,
      {
        type: "stream_event",
        event: { type: "content_block_start", content_block: { type: "tool_use" } },
      },
    ],
    [claude, { type: "system", subtype: "init", mcp_servers: ["active"] }],
    [claude, { type: "system", subtype: "init", tools: "unknown" }],
    [claude, { type: "result", subtype: "success", stop_reason: "tool_use" }],
    [gemini, { type: "tool_use", tool_name: "shell" }],
    [cursor, { type: "tool_call", subtype: "started" }],
    [cursor, { type: "assistant", message: { content: [{ type: "tool_use" }] } }],
    [copilot, { type: "tool.execution_start", data: { toolName: "shell" } }],
    [copilot, { type: "subagent.started" }],
    [copilot, { type: "assistant.message", data: { content: "secret", toolRequests: [{}] } }],
    [copilot, { type: "session.mcp_servers_loaded", data: { servers: [{ status: "connected" }] } }],
    [codex, { type: "item.completed", item: { type: "mcp_tool_call" } }],
  ];
  for (const [p, e] of events)
    assert.throws(() => p.decoder().push(e), { code: "unexpected_tool" });
});

test("failed runs return safe errors without prompts", () => {
  const events: [Provider, unknown][] = [
    [
      claude,
      {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "private input, quota exhausted",
      },
    ],
    [gemini, { type: "result", status: "error", error: { message: "private input, quota" } }],
    [codex, { type: "turn.failed", error: { message: "private input, quota" } }],
    [cursor, { type: "result", is_error: true, result: "private input, quota" }],
    [copilot, { type: "session.error", data: { errorType: "quota", message: "private input" } }],
  ];
  for (const [p, e] of events)
    assert.throws(
      () => p.decoder().push(e),
      (err) => err instanceof BridgeError && err.status === 429 && !err.message.includes("private"),
    );
});

test("Claude emits result-only text, omits thinking, and detects inconsistent partials", () => {
  const d = claude.decoder();
  assert.equal(
    d.push({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } },
    }),
    undefined,
  );
  assert.equal(
    d.push({ type: "result", subtype: "success", result: "final", stop_reason: "max_tokens" }),
    "final",
  );
  assert.equal(d.finish().finish, "length");
  const d2 = claude.decoder();
  d2.push({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: "abc" } },
  });
  assert.throws(() => d2.push({ type: "result", subtype: "success", result: "xyz" }), {
    code: "invalid_cli_output",
  });
});

test("Codex drops commentary and refuses empty or malformed completion events", () => {
  const d = codex.decoder();
  assert.equal(
    d.push({
      type: "item.completed",
      item: { type: "agent_message", phase: "commentary", text: "hidden" },
    }),
    undefined,
  );
  assert.throws(() => d.push({ type: "turn.completed" }), { code: "invalid_cli_output" });
  assert.throws(() => d.push(null), { code: "invalid_cli_output" });
});

test("queue preserves FIFO, removes cancellations, limits overflow, and recovers after errors", async () => {
  const q = new Queue(1, 2);
  const signal = new AbortController().signal;
  const abort = new AbortController();
  const order: number[] = [];
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const a = q.run(signal, async () => {
    order.push(1);
    await hold;
  });
  const b = q.run(abort.signal, async () => order.push(2));
  const c = q.run(signal, async () => {
    order.push(3);
    throw new Error("expected");
  });
  await assert.rejects(
    q.run(signal, async () => false),
    { code: "queue_full" },
  );
  abort.abort();
  await assert.rejects(b, { name: "AbortError" });
  const d = q.run(signal, async () => order.push(4));
  release();
  await a;
  await assert.rejects(c, /expected/);
  await d;
  assert.deepEqual(order, [1, 3, 4]);
});

test("Gemini snapshots add the missing suffix exactly once", () => {
  const decoder = gemini.decoder();
  const update = (content: string, delta: boolean) =>
    decoder.push({ type: "message", role: "assistant", content, delta });
  assert.equal(update("Good", true), "Good");
  assert.equal(update("Good morning", false), " morning");
  assert.equal(update("Good morning", false), "");
  assert.throws(() => update("Different", false), { code: "invalid_cli_output" });
});

test("Cursor keeps repeated partials, ignores thinking, and reconciles both final snapshots", async () => {
  await cursor.check!(async () => "\x1b[32m✓ Logged in as test@example.invalid\x1b[0m");
  const d = cursor.decoder();
  const message = (text: string, timestamp_ms?: number) => ({
    type: "assistant",
    timestamp_ms,
    message: { content: [{ type: "text", text }] },
  });
  assert.equal(
    d.push({ type: "system", subtype: "init", apiKeySource: "login", model: "Auto" }),
    undefined,
  );
  assert.equal(d.push({ type: "thinking", text: "hidden" }), undefined);
  assert.equal(d.push(message("ha", 1)), "ha");
  assert.equal(d.push(message("ha", 2)), "ha");
  assert.equal(d.push(message("haha!")), "!");
  assert.equal(d.push({ type: "result", subtype: "success", result: "haha!" }), "");
  const meta = d.finish();
  assert.equal(meta.upstream, "Auto");
  assert.equal(meta.usage, undefined);
  assert.throws(() => d.push(message("late")), { code: "invalid_cli_output" });
  const mismatch = cursor.decoder();
  mismatch.push(message("partial", 1));
  assert.throws(() => mismatch.push({ type: "result", subtype: "success", result: "different" }), {
    code: "invalid_cli_output",
  });
});

test("Copilot exposes the assistant message once and does not count premium requests as tokens", () => {
  const d = copilot.decoder();
  assert.equal(
    d.push({ type: "assistant.reasoning_delta", data: { deltaContent: "secret" } }),
    undefined,
  );
  assert.equal(d.push({ type: "user.message", data: { content: "ignore" } }), undefined);
  assert.equal(
    d.push({ type: "assistant.message_delta", data: { deltaContent: "hello" } }),
    "hello",
  );
  assert.equal(
    d.push({
      type: "assistant.message",
      data: { content: "hello world", model: "example", toolRequests: [] },
    }),
    " world",
  );
  d.push({ type: "result", exitCode: 0, usage: { premiumRequests: 3 } });
  const meta = d.finish();
  assert.equal(meta.upstream, "example");
  assert.equal(meta.usage, undefined);
  assert.throws(() => d.push({ type: "result", exitCode: 0 }), { code: "invalid_cli_output" });
  const bad = copilot.decoder();
  bad.push({ type: "assistant.message_delta", data: { deltaContent: "hello" } });
  assert.throws(() => bad.push({ type: "assistant.message", data: { content: "different" } }), {
    code: "invalid_cli_output",
  });
});

test("Copilot requires a successful exit and redacts organization quota errors", () => {
  const d = copilot.decoder();
  d.push({ type: "result", exitCode: 1 });
  assert.throws(() => d.finish(), { code: "provider_error" });
  assert.throws(() => copilot.decoder().push({ type: "result" }), { code: "invalid_cli_output" });
  assert.throws(
    () =>
      copilot.decoder().push({
        type: "session.error",
        data: {
          statusCode: 402,
          errorType: "quota",
          message:
            "Your organization or enterprise has exceeded its Copilot budget. private details",
        },
      }),
    (err) =>
      err instanceof BridgeError &&
      err.status === 429 &&
      err.code === "provider_rate_limit" &&
      err.message.includes("budget") &&
      !err.message.includes("private"),
  );
});
