import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { authError, BridgeError, malformed, providerError, toolError } from "../core/errors.ts";
import { ensurePrivateFile, readPrivateText } from "../core/private-files.ts";
import type { Provider } from "../core/types.ts";
import { record, unsent, usage } from "./events.ts";

const report = "usage.json";

// Copilot's JSONL result counts premium requests. Token counts are in a
// separate file written at exit. Never substitute a request count for tokens.
function readUsage(cwd: string) {
  try {
    const text = readPrivateText(join(cwd, report), 256 * 1024);
    if (!text) return;
    const metrics = Object.values(record(JSON.parse(text).modelMetrics));
    if (metrics.length !== 1) return;
    const u = record(record(metrics[0]).usage);
    return usage(u.inputTokens, u.outputTokens, u.cacheReadTokens, u.reasoningTokens);
  } catch {
    // A missing, invalid or unsafe metrics file need not discard the answer.
    return;
  }
}

function copilotError(event: Record<string, unknown>) {
  if (event.type === "session.error" && event.data) {
    const { statusCode, errorType, message } = record(event.data);
    if (
      statusCode === 402 &&
      errorType === "quota" &&
      /organization.*budget/i.test(String(message))
    )
      return new BridgeError(
        429,
        "provider_rate_limit",
        "Your organization has reached its GitHub Copilot budget. Contact your administrator.",
      );
  }
  return providerError("copilot", JSON.stringify(event));
}

export const copilot: Provider = {
  id: "copilot",
  binary: "copilot",
  statusHint: "installed (sign-in checked on first request, use copilot login)",
  environment(cwd) {
    return {
      COPILOT_ALLOW_PROCESS_SPAWN: "0",
      COPILOT_AUTO_UPDATE: "false",
      COPILOT_DISABLE_LOGIN_SHELL_ENV: "1",
      COPILOT_PLUGIN_DIR_ONLY: "true",
      COPILOT_PROVIDERS_CONFIG: join(cwd, "providers.json"),
      COPILOT_TELEMETRY_DISABLED: "1",
    };
  },
  async prepare(cwd, probe) {
    // Use GitHub routing even if a separate custom provider was saved in the CLI.
    await writeFile(join(cwd, "providers.json"), '{"providers":[]}', { mode: 0o600 });
    ensurePrivateFile(join(cwd, report), "");
    const list = await probe(["mcp", "list", "--json"]);
    let disabledMcpServers: string[];
    try {
      disabledMcpServers = Object.keys(record(JSON.parse(list).mcpServers));
    } catch {
      malformed();
    }
    const dir = join(cwd, ".github", "copilot");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(
      join(dir, "settings.json"),
      JSON.stringify({ disableAllHooks: true, disabledMcpServers }),
      { mode: 0o600 },
    );
  },
  launch(input, model) {
    return {
      input,
      args: [
        "--output-format",
        "json",
        "--stream",
        "on",
        "--usage-output-file",
        report,
        "--no-auto-update",
        "--no-custom-instructions",
        "--no-ask-user",
        "--disable-builtin-mcps",
        "--disallow-temp-dir",
        "--sync-session=off",
        "--log-level",
        "none",
        // Trust only our fresh directory for this invocation so its hook and
        // MCP restrictions apply. An empty tool filter can mean all tools.
        "--trust-folder",
        "--available-tools",
        "promptport_no_tools",
        "--deny-tool",
        "shell",
        "write",
        "read",
        "url",
        "memory",
        "--model",
        model ?? "auto",
      ],
    };
  },
  decoder(cwd) {
    let sent = "";
    let upstream: string | undefined;
    let exitCode: number | undefined;
    return {
      push(event) {
        const e = record(event);
        if (exitCode !== undefined) malformed();
        if (e.type === "session.error" || e.type === "error") throw copilotError(e);
        if (/^(tool\.|subagent\.|permission\.)/.test(String(e.type))) toolError();
        if (e.type === "session.mcp_servers_loaded") {
          const { servers } = record(e.data);
          if (!Array.isArray(servers) || servers.some((s) => record(s).status !== "disabled"))
            toolError();
        }
        if (e.type === "model.call_final_result" && record(e.data).isByok === true)
          throw authError("copilot");
        if (e.type === "assistant.message_delta") {
          const { deltaContent } = record(e.data);
          if (typeof deltaContent !== "string") malformed();
          sent += deltaContent;
          return deltaContent;
        }
        if (e.type === "assistant.message") {
          const { content, model, toolRequests } = record(e.data);
          if (toolRequests !== undefined && (!Array.isArray(toolRequests) || toolRequests.length))
            toolError();
          if (typeof model === "string") upstream = model;
          const delta = unsent(content, sent);
          sent += delta;
          return delta;
        }
        if (e.type === "result") {
          if (typeof e.exitCode !== "number") malformed();
          // A nonzero exit also emits the reason on stderr. Let the runner
          // classify it (e.g. missing login) before checking the final marker.
          exitCode = e.exitCode;
        }
        return undefined;
      },
      finish() {
        if (exitCode === undefined) malformed();
        if (exitCode !== 0) throw providerError("copilot", "");
        return { finish: "stop", upstream, usage: cwd ? readUsage(cwd) : undefined };
      },
    };
  },
};
