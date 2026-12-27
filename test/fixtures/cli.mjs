#!/usr/bin/env node
// A local executable, not a mocked HTTP response. It exercises the actual
// argument lists, JSONL transport, environment filtering and process teardown.
import { readFileSync, existsSync } from "node:fs";
import { startTurn, streamTurn } from "./app-server.mjs";
import { setTimeout as wait } from "node:timers/promises";

const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");
if (args[0] === "login") {
  console.error("Logged in using ChatGPT");
  process.exit(0);
}
if (args[0] === "auth") {
  emit({ loggedIn: true, authMethod: "claude.ai", apiProvider: "firstParty" });
  process.exit(0);
}
const rpc = args.includes("app-server");
const input = rpc ? await startTurn(emit) : readFileSync(0, "utf8");
const transcript = JSON.parse(input.split("Conversation:\n")[1]);
const query = transcript.at(-1).content;
if (
  ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY", "BRIDGE_TOKEN", "GEMINI_API_KEY"].some(
    (k) => k in process.env,
  ) ||
  input.includes("@") ||
  args.some((s) => s.includes("never-on-command-line"))
)
  process.exit(80);

// Block generation until the HTTP client has observed the first real delta.
// A buffering regression cannot pass this test by chopping up the final answer.
async function gate() {
  if (query.startsWith("gate:")) {
    const file = query.slice(5);
    while (!existsSync(file)) await wait(10);
  }
}
if (query === "hang") {
  process.on("SIGTERM", () => {});
  setInterval(() => {}, 2000);
  await new Promise(() => {});
}
if (query === "disconnect") {
  process.on("SIGTERM", () => {});
  if (rpc) {
    const p = { threadId: "thread", turnId: "turn" };
    emit({
      method: "item/started",
      params: { ...p, item: { id: "id", type: "agentMessage", phase: "final_answer", text: "" } },
    });
    emit({
      method: "item/agentMessage/delta",
      params: { ...p, itemId: "id", delta: String(process.pid) },
    });
  } else emit({ type: "message", role: "assistant", delta: true, content: String(process.pid) });
  setInterval(() => {}, 2000);
  await new Promise(() => {});
}
if (query === "big") {
  process.stdout.write("x".repeat(150000));
} else if (query === "error") {
  console.error("429 quota exceeded: do not reveal this diagnostic");
  process.exitCode = 1;
} else if (query === "broken") console.log('{"type":"invalid"');
else if (query === "truncated") emit({ type: "turn.started" });
else if (rpc) await streamTurn(query, emit, gate, args);
else if (query === "tool") emit({ type: "item.started", item: { type: "command_execution" } });
else if (query === "partial-error") {
  emit({ type: "message", role: "assistant", delta: true, content: "partial" });
  await wait(20);
  emit({ type: "result", status: "error", error: { message: "sensitive text" } });
} else if (args.includes("exec")) {
  if (!args.includes("--ephemeral") || !args.includes("read-only") || args.at(-1) !== "-")
    process.exit(82);
  emit({ type: "thread.started" });
  emit({
    type: "item.completed",
    item: { type: "agent_message", phase: "commentary", text: "ignore" },
  });
  const answer = query.startsWith('{"functions":')
    ? JSON.stringify({ call: { name: "echo", arguments: { word: "orange" } } })
    : query === "json"
      ? '{"ok":true}'
      : query === "inspect"
        ? JSON.stringify(transcript)
        : query === "model"
          ? args[args.indexOf("--model") + 1]
          : "Works 🐋";
  const bytes = Buffer.from(
    JSON.stringify({
      type: "item.completed",
      item: { type: "agent_message", phase: "final_answer", text: answer },
    }) + "\r\n",
  );
  const i = Math.max(bytes.indexOf("🐋") + 1, 3);
  process.stdout.write(bytes.subarray(0, i));
  await wait(5);
  process.stdout.write(bytes.subarray(i));
  process.stdout.write(
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: 9, output_tokens: 2 } }),
  );
} else if (args.includes("--restricted")) {
  if (args[args.indexOf("--tools") + 1] !== "" || !args.includes("--strict-mcp-config"))
    process.exit(84);
  emit({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  for (const text of ["Good ", "morning"]) {
    emit({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
    if (text === "Good ") await gate();
  }
  emit({ type: "assistant", message: { content: [{ type: "text", text: "Good morning" }] } });
  emit({
    type: "result",
    subtype: "success",
    result: "Good morning",
    is_error: false,
    usage: {
      input_tokens: 3,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 1,
      output_tokens: 2,
    },
  });
} else {
  const rules = readFileSync(args[args.indexOf("--policy") + 1], "utf8");
  if (
    !rules.includes('decision = "deny"') ||
    JSON.parse(readFileSync(".gemini/settings.json")).hooksConfig.enabled !== false
  )
    process.exit(86);
  emit({ type: "init" });
  emit({ type: "message", role: "user", content: "ignore me" });
  emit({ type: "message", role: "assistant", content: "Hello ", delta: true });
  await gate();
  emit({ type: "message", role: "assistant", content: "world", delta: true });
  emit({ type: "result", status: "success", stats: { input_tokens: 6, output_tokens: 2 } });
}
