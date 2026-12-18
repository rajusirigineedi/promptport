import { authError, malformed, providerError, toolError } from "../core/errors.ts";
import type { Provider, Usage } from "../core/types.ts";
import { record, usage } from "./events.ts";
import { codexStream } from "./codex-stream.ts";

// Keep a conservative capability set. Unsupported flags must fail closed.
const disabled = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "multi_agent",
  "image_generation",
  "view_image",
  "browser_use",
  "computer_use",
  "code_mode_host",
  "js_repl",
  "memories",
];

const restrictions = [
  ...disabled.flatMap((feature) => ["--disable", feature]),
  "-c",
  'web_search="disabled"',
  "-c",
  'approval_policy="never"',
  "-c",
  'model_reasoning_effort="low"',
];

export const codex: Provider = {
  id: "codex",
  binary: "codex",
  signInHint: "Run codex login using ChatGPT.",
  async check(probe) {
    const status = await probe(["login", "status"]).catch(() => "");
    if (!/^Logged in using ChatGPT\b/im.test(status.trim())) throw authError("codex");
  },
  streamSession(input, model) {
    return codexStream(input, model, restrictions);
  },
  launch(input, model) {
    const args = [
      "--no-daemon",
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--sandbox",
      "read-only",
      "--json",
      "--color",
      "never",
      ...restrictions,
      ...(model ? ["--model", model] : []),
      "-",
    ];
    return { args, input };
  },
  decoder() {
    let answer: string | undefined;
    let stats: Usage | undefined;
    let done = false;
    return {
      push(event) {
        const e = record(event);
        if (done) malformed();
        if (e.type === "error" || e.type === "turn.failed") {
          throw providerError("codex", JSON.stringify(e));
        }
        if (e.type === "item.started" || e.type === "item.completed") {
          const item = record(e.item);
          if (item.type === "error" && item.severity !== "warning")
            throw providerError("codex", String(item.message));
          if (!["error", "reasoning", "agent_message", "todo_list"].includes(String(item.type)))
            toolError();
          // Commentary and internal planning must never become assistant text.
          if (
            e.type === "item.completed" &&
            item.type === "agent_message" &&
            (item.phase == null || item.phase === "final_answer")
          ) {
            if (typeof item.text !== "string") malformed();
            answer = item.text;
          }
        }
        if (e.type === "turn.completed") {
          if (answer === undefined) malformed();
          done = true;
          if (e.usage) {
            const u = record(e.usage);
            stats = usage(
              u.input_tokens,
              u.output_tokens,
              u.cached_input_tokens,
              u.reasoning_output_tokens,
            );
          }
          return answer;
        }
        return undefined;
      },
      finish() {
        if (!done) malformed();
        return { finish: "stop", usage: stats };
      },
    };
  },
};
