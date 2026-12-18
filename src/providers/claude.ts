import { authError, malformed, providerError, toolError } from "../core/errors.ts";
import type { Provider, Usage } from "../core/types.ts";
import { count, record, usage } from "./events.ts";

export const claude: Provider = {
  id: "claude",
  binary: "claude",
  signInHint: "Run claude auth login using your Claude plan.",
  async check(probe) {
    const text = await probe(["auth", "status", "--json"]).catch(() => "");
    let status;
    try {
      status = record(JSON.parse(text));
    } catch {
      throw authError("claude");
    }
    if (
      status.loggedIn !== true ||
      status.authMethod !== "claude.ai" ||
      status.apiProvider !== "firstParty"
    )
      throw authError("claude");
  },
  launch(input, model) {
    const args = [
      "--print",
      "--output-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--no-session-persistence",
      "--permission-mode",
      "dontAsk",
      "--restricted",
      "--disable-slash-commands",
      "--no-chrome",
      "--tools",
      "",
      "--strict-mcp-config",
      "--system-prompt",
      "You answer the supplied conversation as a text assistant. Do not use tools.",
      ...(model ? ["--model", model] : []),
    ];
    return { args, input };
  },
  decoder() {
    let sent = "";
    let done = false;
    let stats: Usage | undefined;
    let upstream: string | undefined;
    let length = false;
    return {
      push(event) {
        const e = record(event);
        if (done) malformed();
        if (e.type === "system" && e.subtype === "init" && typeof e.model === "string")
          upstream = e.model;
        if (e.type === "error") throw providerError("claude", JSON.stringify(e));
        if (
          e.type === "system" &&
          e.subtype === "init" &&
          ["tools", "mcp_servers"].some((k) => Array.isArray(e[k]) && e[k].length)
        )
          toolError();
        if (e.type === "stream_event") {
          const part = record(e.event);
          if (
            part.type === "content_block_start" &&
            String(record(part.content_block).type).includes("tool")
          )
            toolError();
          if (part.type === "content_block_delta") {
            const delta = record(part.delta);
            if (delta.type === "text_delta" && typeof delta.text === "string") {
              sent += delta.text;
              return delta.text;
            }
          }
        }
        if (e.type === "assistant" && e.message) {
          const content = record(e.message).content;
          if (
            Array.isArray(content) &&
            content.some((b) => String(record(b).type).includes("tool"))
          )
            toolError();
        }
        if (e.type === "result") {
          if (e.is_error || e.subtype !== "success")
            throw providerError("claude", JSON.stringify(e));
          done = true;
          length = e.stop_reason === "max_tokens";
          if (e.usage) {
            const u = record(e.usage);
            const input = count(u.input_tokens);
            const cached = count(u.cache_read_input_tokens) ?? 0;
            stats = usage(
              input === undefined
                ? undefined
                : input + cached + (count(u.cache_creation_input_tokens) ?? 0),
              u.output_tokens,
              cached,
            );
          }
          if (typeof e.result !== "string" || !e.result.startsWith(sent)) malformed();
          // Some CLI versions emit the whole answer, others also emit deltas.
          return e.result.slice(sent.length);
        }
        return undefined;
      },
      finish() {
        if (!done) malformed();
        return { finish: length ? "length" : "stop", usage: stats, upstream };
      },
    };
  },
};
