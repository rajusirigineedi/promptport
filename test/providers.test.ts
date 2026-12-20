import test from "node:test";
import assert from "node:assert/strict";
import { claude } from "../src/providers/claude.ts";
import { codex } from "../src/providers/codex.ts";
import { gemini } from "../src/providers/gemini.ts";
import { registry } from "../src/providers/index.ts";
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
    claude.check!(async () =>
      JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" }),
    ),
    { code: "provider_auth_required" },
  );
});

test("all adapters keep prompts out of argv, require success and isolate state", () => {
  for (const p of [claude, codex, gemini]) {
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
