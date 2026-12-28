#!/usr/bin/env node
// A local executable, not a mocked HTTP response. It exercises the actual
// argument lists, JSONL transport, environment filtering and process teardown.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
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
if (args[0] === "status") {
  console.log("✓ Logged in as test@example.invalid");
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "list" && args[2] === "--json") {
  emit({ mcpServers: { example: { enabled: true } } });
  process.exit(0);
}
const rpc = args.includes("app-server");
const input = rpc ? await startTurn(emit) : readFileSync(0, "utf8");
const transcript = JSON.parse(input.split("Conversation:\n")[1]);
const query = transcript.at(-1).content;
function reply(fallback) {
  if (query.startsWith('{"functions":'))
    return JSON.stringify({ call: { name: "echo", arguments: { word: "orange" } } });
  if (query === "json") return '{"ok":true}';
  if (query === "model") return args[args.indexOf("--model") + 1];
  return fallback;
}
if (
  [
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "ANTHROPIC_API_KEY",
    "BRIDGE_TOKEN",
    "GEMINI_API_KEY",
    "CURSOR_API_KEY",
    "COPILOT_GITHUB_TOKEN",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "COPILOT_PROVIDER_API_KEY",
    "COPILOT_PROVIDER_BASE_URL",
    "COPILOT_ALLOW_ALL",
  ].some((k) => k in process.env) ||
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
  } else if (args.includes("--stream-partial-output")) {
    emit({
      type: "assistant",
      timestamp_ms: 1,
      message: { content: [{ type: "text", text: String(process.pid) }] },
    });
  } else if (args.includes("--disable-builtin-mcps")) {
    emit({ type: "assistant.message_delta", data: { deltaContent: String(process.pid) } });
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
  const answer = query === "inspect" ? JSON.stringify(transcript) : reply("Works 🐋");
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
} else if (args.includes("--stream-partial-output")) {
  const { permissions } = JSON.parse(readFileSync(".cursor/cli.json"));
  if (
    args[args.indexOf("--mode") + 1] !== "ask" ||
    args[args.indexOf("--sandbox") + 1] !== "enabled" ||
    args[args.indexOf("--output-format") + 1] !== "stream-json" ||
    !args.includes("--print") ||
    args.includes("--force") ||
    args.includes("--approve-mcps") ||
    !permissions.deny.includes("Shell(*)") ||
    permissions.allow.length
  )
    process.exit(87);
  emit({ type: "system", subtype: "init", apiKeySource: "login", model: "Auto" });
  emit({ type: "thinking", subtype: "delta", text: "hidden" });
  const answer = reply("Orange sky");
  const message = (text) => ({ role: "assistant", content: [{ type: "text", text }] });
  emit({ type: "assistant", timestamp_ms: 1, message: message(answer.slice(0, 7)) });
  await gate();
  emit({ type: "assistant", timestamp_ms: 2, message: message(answer.slice(7)) });
  emit({ type: "assistant", message: message(answer) });
  emit({
    type: "result",
    subtype: "success",
    result: answer,
    is_error: false,
    usage: { inputTokens: 7, outputTokens: 2 },
  });
} else if (args.includes("--disable-builtin-mcps")) {
  const settings = JSON.parse(readFileSync(".github/copilot/settings.json"));
  if (
    args[args.indexOf("--available-tools") + 1] !== "promptport_no_tools" ||
    args[args.indexOf("--output-format") + 1] !== "json" ||
    args[args.indexOf("--stream") + 1] !== "on" ||
    !args.includes("--deny-tool") ||
    !args.includes("--no-custom-instructions") ||
    !args.includes("--sync-session=off") ||
    !args.includes("--trust-folder") ||
    !settings.disableAllHooks ||
    !settings.disabledMcpServers.includes("example") ||
    process.env.COPILOT_ALLOW_PROCESS_SPAWN !== "0" ||
    process.env.COPILOT_DISABLE_LOGIN_SHELL_ENV !== "1" ||
    process.env.COPILOT_PLUGIN_DIR_ONLY !== "true" ||
    JSON.parse(readFileSync(process.env.COPILOT_PROVIDERS_CONFIG)).providers.length
  )
    process.exit(88);
  if (query === "login-required") {
    emit({ type: "result", exitCode: 1 });
    console.error("No authentication information found. Private details");
    process.exitCode = 1;
  } else {
    emit({
      type: "session.mcp_servers_loaded",
      data: { servers: [{ name: "example", status: "disabled" }] },
    });
    emit({ type: "assistant.reasoning_delta", data: { deltaContent: "hidden" } });
    const content = reply("Blue moon");
    emit({ type: "assistant.message_delta", data: { deltaContent: content.slice(0, 5) } });
    await gate();
    emit({ type: "assistant.message_delta", data: { deltaContent: content.slice(5) } });
    emit({ type: "assistant.message", data: { model: "test", content, toolRequests: [] } });
    emit({ type: "model.call_final_result", data: { isByok: false } });
    emit({ type: "result", exitCode: 0, usage: { premiumRequests: 1 } });
    const usage = { inputTokens: 11, outputTokens: 2, cacheReadTokens: 5, reasoningTokens: 1 };
    writeFileSync(
      args[args.indexOf("--usage-output-file") + 1],
      JSON.stringify({ modelMetrics: { test: { usage } } }),
    );
  }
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
