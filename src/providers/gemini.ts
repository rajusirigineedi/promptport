import { fileURLToPath } from "node:url";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { authError, malformed, providerError, toolError } from "../core/errors.ts";
import type { Provider, Usage } from "../core/types.ts";
import { record, usage } from "./events.ts";

const rules = fileURLToPath(new URL("./deny-tools.toml", import.meta.url));

export const gemini: Provider = {
  id: "gemini",
  binary: "gemini",
  signInHint: "Select an eligible Google account in gemini. Consumer sign-in has ended.",
  statusHint: "Google sign-in selected (eligibility unverified)",
  async check() {
    // No CLI status command. Check only the selected mode, never OAuth files.
    try {
      const raw = await readFile(join(homedir(), ".gemini", "settings.json"), "utf8");
      if (JSON.parse(raw)?.security?.auth?.selectedType === "oauth-personal") return;
    } catch {
      /* Missing or invalid settings cannot establish a safe account mode. */
    }
    throw authError("gemini");
  },
  async prepare(cwd) {
    const dir = join(cwd, ".gemini");
    await mkdir(dir, { mode: 0o700 });
    await writeFile(
      join(dir, "settings.json"),
      JSON.stringify({
        hooksConfig: { enabled: false },
        security: { auth: { enforcedType: "oauth-personal" } },
      }),
      { mode: 0o600 },
    );
  },
  launch(input, model) {
    return {
      input,
      args: [
        "-p",
        "Respond to the preceding JSON conversation, using text only.",
        "--output-format",
        "stream-json",
        "--extensions",
        "none",
        "--allowed-mcp-server-names",
        "bridge_none",
        "--policy",
        rules,
        "--admin-policy",
        rules,
        ...(model ? ["--model", model] : []),
      ],
    };
  },
  decoder() {
    let stats: Usage | undefined;
    let upstream: string | undefined;
    let done = false;
    let sent = "";
    return {
      push(event) {
        const e = record(event);
        if (done) malformed();
        if (e.type === "init" && typeof e.model === "string") upstream = e.model;
        if (e.type === "tool_use" || e.type === "tool_result") toolError();
        if (e.type === "error" && e.severity !== "warning")
          throw providerError("gemini", JSON.stringify(e));
        if (e.type === "message" && e.role === "assistant") {
          if (typeof e.content !== "string") malformed();
          if (e.delta === false && sent && !e.content.startsWith(sent)) malformed();
          const delta = e.delta === false ? e.content.slice(sent.length) : e.content;
          sent += delta;
          return delta;
        }
        if (e.type === "result") {
          if (e.status !== "success") throw providerError("gemini", JSON.stringify(e));
          done = true;
          if (e.stats) {
            const s = record(e.stats);
            stats = usage(s.input_tokens, s.output_tokens, s.cached, s.thought_tokens);
          }
        }
        return undefined;
      },
      finish() {
        if (!done) malformed();
        return { finish: "stop", usage: stats, upstream };
      },
    };
  },
};
