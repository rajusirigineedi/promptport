import { authError, BridgeError, malformed, providerError, toolError } from "../core/errors.ts";
import type { JsonChannel, StreamSession, Usage } from "../core/types.ts";
import { record, unsent, usage } from "./events.ts";

type Fields = Record<string, unknown>;

function id(value: unknown) {
  if (typeof value !== "string" || !value) malformed();
  return value;
}

function visiblePhase(phase: unknown) {
  return phase === "final_answer" || phase === "partial_answer";
}

// An agent message arrives as start, deltas and a full snapshot. Stream only
// visible answer items and reconcile the snapshot without replaying text.
function answers() {
  let active: { id: string; phase: unknown; sent: string } | undefined;
  let completed = false;
  return {
    delta(params: Fields) {
      if (!active || active.id !== params.itemId || typeof params.delta !== "string") malformed();
      if (!visiblePhase(active.phase)) return;
      active.sent += params.delta;
      return params.delta;
    },
    item(item: Fields, starting: boolean) {
      if (item.type === "reasoning" || item.type === "userMessage" || item.type === "plan") return;
      if (item.type !== "agentMessage") toolError();
      if (starting) {
        if (active) malformed();
        active = { id: id(item.id), phase: item.phase, sent: "" };
        return;
      }
      if (!active || active.id !== item.id) malformed();
      const { phase, sent } = active;
      active = undefined;
      if (phase === "commentary") return;
      // Legacy models can omit the phase. Only release those once complete.
      const finalPhase = item.phase ?? phase;
      if (finalPhase != null && !visiblePhase(finalPhase)) {
        if (sent) malformed();
        return;
      }
      const suffix = unsent(item.text, sent);
      completed = true;
      return suffix;
    },
    validate() {
      if (active || !completed) malformed();
    },
  };
}

// One private stdio connection, one isolated thread, one turn. A protocol error
// must never trigger a second billable request through another transport.
export function codexStream(
  input: string,
  model: string | undefined,
  restrictions: string[],
): StreamSession {
  const answer = answers();
  let channel: JsonChannel;
  let pending = 0;
  let threadId: string | undefined;
  let turnId: string | undefined;
  let stats: Usage | undefined;
  let upstream: string | undefined;
  let done = false;

  function request(method: string, params: object) {
    channel.send({ id: ++pending, method, params });
  }

  function reply(e: Fields) {
    if (e.method != null) toolError(); // Never grant server-initiated approvals.
    if (e.id !== pending) malformed();
    if (e.error) {
      const error = record(e.error);
      if (error.code === -32601 || error.code === -32602 || error.code === -32600)
        throw new BridgeError(
          502,
          "unsupported_cli_version",
          "Codex rejected the streaming protocol. Update the Codex CLI or use stream: false.",
        );
      throw providerError("codex", JSON.stringify(error));
    }
    const result = record(e.result);
    switch (e.id) {
      case 1:
        channel.send({ method: "initialized" });
        request("account/read", { refreshToken: false });
        break;
      case 2:
        if (!result.account || record(result.account).type !== "chatgpt") throw authError("codex");
        request("thread/start", {
          ephemeral: true,
          isolatedDynamicTools: true,
          dynamicTools: [],
          environments: [],
          baseInstructions: "You are a text-only assistant. Never use tools or take actions.",
          developerInstructions: "Answer the supplied conversation. Return the answer alone.",
        });
        break;
      case 3: {
        const thread = record(result.thread);
        const sandbox = record(result.sandbox);
        if (
          thread.ephemeral !== true ||
          result.modelProvider !== "openai" ||
          result.approvalPolicy !== "never" ||
          sandbox.type !== "readOnly" ||
          sandbox.networkAccess !== false ||
          !Array.isArray(result.instructionSources) ||
          result.instructionSources.length > 0
        )
          throw new BridgeError(
            502,
            "unsafe_session",
            "Codex did not confirm the requested isolated session.",
          );
        if (typeof result.model === "string") upstream = result.model;
        threadId = id(thread.id);
        request("turn/start", {
          threadId,
          input: [{ type: "text", text: input, text_elements: [] }],
          effort: "low",
        });
        break;
      }
      case 4:
        if (turnId) malformed();
        turnId = id(record(result.turn).id);
        break;
      default:
        malformed();
    }
  }

  return {
    args: [
      "--no-daemon",
      "app-server",
      "--stdio",
      ...restrictions,
      "-c",
      'model_provider="openai"',
      "-c",
      'history.persistence="none"',
      "-c",
      "notify=[]",
      "-c",
      "mcp_servers={}",
      "-c",
      'sandbox_mode="read-only"',
      "-c",
      "analytics.enabled=false",
      ...(model ? ["-c", "model=" + JSON.stringify(model)] : []),
    ],
    start(io) {
      channel = io;
      request("initialize", {
        clientInfo: { name: "promptport", title: "PromptPort", version: "1.0.0" },
        capabilities: { experimentalApi: true, requestAttestation: false },
      });
    },
    push(event) {
      const e = record(event);
      if (done) return;
      if (e.id != null) {
        reply(e);
        return;
      }
      if (typeof e.method !== "string") malformed();
      if (e.method === "error") {
        const p = record(e.params);
        if (p.willRetry !== true) throw providerError("codex", JSON.stringify(p.error ?? {}));
        return;
      }
      if (e.method === "mcpServer/startupStatus/updated") toolError();
      if (
        ![
          "thread/tokenUsage/updated",
          "turn/completed",
          "item/started",
          "item/completed",
          "item/agentMessage/delta",
        ].includes(e.method)
      )
        return;
      const p = record(e.params);
      if (!threadId || !turnId || p.threadId !== threadId) malformed();
      if (e.method === "turn/completed") {
        const turn = record(p.turn);
        if (turn.id !== turnId) malformed();
        if (turn.status !== "completed" || turn.error)
          throw providerError("codex", JSON.stringify(turn.error ?? {}));
        answer.validate();
        done = true;
        channel.end();
        return;
      }
      if (p.turnId !== turnId) malformed();
      if (e.method === "thread/tokenUsage/updated") {
        const total = record(record(p.tokenUsage).total);
        stats = usage(
          total.inputTokens,
          total.outputTokens,
          total.cachedInputTokens,
          total.reasoningOutputTokens,
        );
        return;
      }
      if (e.method === "item/agentMessage/delta") return answer.delta(p);
      return answer.item(record(p.item), e.method === "item/started");
    },
    finish() {
      if (!done) malformed();
      return { finish: "stop", usage: stats, upstream };
    },
  };
}
