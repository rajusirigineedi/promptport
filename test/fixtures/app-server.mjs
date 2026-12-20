// Duplex Codex fixture. The prompt is accepted only after the full handshake.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";

export async function startTurn(emit) {
  const lines = createInterface({ input: process.stdin });
  const requests = lines[Symbol.asyncIterator]();
  const receive = async (method) => {
    const { value } = await requests.next();
    const message = JSON.parse(value);
    assert.equal(message.method, method);
    return message;
  };
  const init = await receive("initialize");
  assert.equal(init.params.capabilities.experimentalApi, true);
  emit({ id: init.id, result: {} });
  await receive("initialized");
  const account = await receive("account/read");
  emit({ id: account.id, result: { account: { type: "chatgpt" } } });
  const start = await receive("thread/start");
  assert.equal(start.params.ephemeral, true);
  assert.equal(start.params.isolatedDynamicTools, true);
  assert.deepEqual(start.params.environments, []);
  assert.deepEqual(start.params.dynamicTools, []);
  emit({
    id: start.id,
    result: {
      thread: { id: "thread", ephemeral: true },
      modelProvider: "openai",
      approvalPolicy: "never",
      sandbox: { type: "readOnly", networkAccess: false },
      instructionSources: [],
    },
  });
  const turn = await receive("turn/start");
  assert.equal(turn.params.threadId, "thread");
  emit({ id: turn.id, result: { turn: { id: "turn", status: "inProgress" } } });
  lines.close();
  return turn.params.input[0].text;
}

export async function streamTurn(query, emit, gate, args) {
  const event = (method, fields) =>
    emit({ method, params: { threadId: "thread", turnId: "turn", ...fields } });
  const item = (stage, id, phase, text) =>
    event("item/" + stage, { item: { type: "agentMessage", id, phase, text } });
  const delta = (itemId, delta) => event("item/agentMessage/delta", { itemId, delta });
  if (query === "tool") {
    event("item/started", { item: { type: "commandExecution" } });
    return;
  }
  event("item/reasoning/textDelta", { delta: "private reasoning" });
  item("started", "comment", "commentary", "");
  delta("comment", "private update");
  item("completed", "comment", "commentary", "private update");
  item("started", "answer", "final_answer", "");
  const first =
    query === "model" ? JSON.parse(args.find((s) => s.startsWith("model=")).slice(6)) : "Works ";
  delta("answer", first);
  await gate();
  if (query === "partial-error") {
    event("turn/completed", {
      turn: { id: "turn", status: "failed", error: { message: "sensitive text" } },
    });
    return;
  }
  if (query === "mismatch") {
    item("completed", "answer", "final_answer", "conflicting snapshot");
    return;
  }
  delta("answer", "🐋");
  item("completed", "answer", "final_answer", first + "🐋");
  event("thread/tokenUsage/updated", {
    tokenUsage: { total: { inputTokens: 9, outputTokens: 2, cachedInputTokens: 3 } },
  });
  event("turn/completed", { turn: { id: "turn", status: "completed", error: null } });
  process.stdin.resume(); // The bridge must explicitly close the input pipe.
}
