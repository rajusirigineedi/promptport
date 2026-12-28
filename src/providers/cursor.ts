import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { authError, malformed, providerError, toolError } from "../core/errors.ts";
import type { Provider, Usage } from "../core/types.ts";
import { record, unsent, usage } from "./events.ts";

function assistantText(message: unknown) {
  const { content } = record(message);
  if (!Array.isArray(content)) malformed();
  let text = "";
  for (const block of content) {
    const part = record(block);
    if (String(part.type).includes("tool")) toolError();
    if (part.type !== "text") continue;
    if (typeof part.text !== "string") malformed();
    text += part.text;
  }
  return text;
}

export const cursor: Provider = {
  id: "cursor",
  binary: "cursor-agent",
  signInHint: "Run cursor-agent login, then check cursor-agent status.",
  environment: () => ({ NO_OPEN_BROWSER: "1" }),
  async check(probe) {
    const status = await probe(["status"]).catch(() => "");
    if (!/^\s*(?:✓\s*)?logged in as\s+\S/im.test(stripVTControlCharacters(status)))
      throw authError("cursor");
  },
  async prepare(cwd) {
    const dir = join(cwd, ".cursor");
    await mkdir(dir, { mode: 0o700 });
    const deny = ["Read(**)", "Write(**)", "Shell(*)", "Mcp(*)", "WebFetch(*)"];
    await writeFile(join(dir, "cli.json"), JSON.stringify({ permissions: { allow: [], deny } }), {
      mode: 0o600,
    });
  },
  launch(input, model) {
    return {
      input,
      args: [
        "--print",
        "--mode",
        "ask",
        "--sandbox",
        "enabled",
        "--output-format",
        "stream-json",
        "--stream-partial-output",
        ...(model ? ["--model", model] : []),
      ],
    };
  },
  decoder() {
    let sent = "";
    let done = false;
    let upstream: string | undefined;
    let stats: Usage | undefined;
    return {
      push(event) {
        const e = record(event);
        if (done) malformed();
        if (e.type === "error" || e.is_error) throw providerError("cursor", JSON.stringify(e));
        if (String(e.type).startsWith("tool") || e.stop_reason === "tool_use") toolError();
        if (e.type === "system" && e.subtype === "init") {
          if (e.apiKeySource !== undefined && e.apiKeySource !== "login") throw authError("cursor");
          if (typeof e.model === "string") upstream = e.model;
        }
        if (e.type === "assistant") {
          const text = assistantText(e.message);
          if (!text) return;
          // Cursor timestamps the partial chunks, then repeats the full message
          // without a timestamp. Identical consecutive chunks are still real text.
          const delta = e.timestamp_ms !== undefined ? text : unsent(text, sent);
          sent += delta;
          return delta;
        }
        if (e.type === "result") {
          if (e.subtype !== "success") throw providerError("cursor", JSON.stringify(e));
          done = true;
          if (e.usage) {
            const u = record(e.usage);
            stats = usage(u.inputTokens, u.outputTokens, u.cacheReadTokens, u.reasoningTokens);
          }
          return unsent(e.result, sent);
        }
        return undefined;
      },
      finish() {
        if (!done) malformed();
        return { finish: "stop", upstream, usage: stats };
      },
    };
  },
};
