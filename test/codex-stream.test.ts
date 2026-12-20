import test from "node:test";
import assert from "node:assert/strict";
import { codex } from "../src/providers/codex.ts";

function start() {
  const sent: object[] = [];
  const session = codex.streamSession!("private prompt");
  let closed = false;
  session.start({
    send(msg) {
      sent.push(msg);
    },
    end() {
      closed = true;
    },
  });
  session.push({ id: 1, result: {} });
  return { session, sent, closed: () => closed };
}
const account = { id: 2, result: { account: { type: "chatgpt" } } };
const thread = {
  thread: { id: "t", ephemeral: true },
  modelProvider: "openai",
  approvalPolicy: "never",
  sandbox: { type: "readOnly", networkAccess: false },
  instructionSources: [],
};

test("Codex verifies account and restrictions before transmitting the prompt", () => {
  const { session, sent } = start();
  assert.throws(() => session.push({ id: 2, result: { account: { type: "apiKey" } } }), {
    code: "provider_auth_required",
  });
  assert.ok(!JSON.stringify(sent).includes("private prompt"));

  for (const change of [
    { approvalPolicy: "on-request" },
    { sandbox: { type: "dangerFullAccess" } },
    { sandbox: { type: "readOnly" } },
    { sandbox: { type: "readOnly", networkAccess: true } },
    { instructionSources: undefined },
    { instructionSources: "unknown" },
    { modelProvider: "custom" },
    { thread: { id: "t", ephemeral: false } },
    { instructionSources: ["extra"] },
  ]) {
    const s = start();
    s.session.push(account);
    assert.throws(() => s.session.push({ id: 3, result: { ...thread, ...change } }), {
      code: "unsafe_session",
    });
    assert.ok(!JSON.stringify(s.sent).includes("private prompt"));
  }
});

test("Codex rejects approvals and unsupported session protocols", () => {
  const { session } = start();
  assert.throws(() => session.push({ id: 8, method: "item/commandExecution/requestApproval" }), {
    code: "unexpected_tool",
  });
  assert.throws(() => session.push({ id: 2, error: { code: -32601 } }), {
    code: "unsupported_cli_version",
  });
  assert.throws(() => session.finish(), { code: "invalid_cli_output" });
});

function turn() {
  const { session, closed } = start();
  session.push(account);
  session.push({ id: 3, result: thread });
  session.push({ id: 4, result: { turn: { id: "v" } } });
  const notify = (method: string, params: object) =>
    session.push({ method, params: { threadId: "t", turnId: "v", ...params } });
  const begin = (phase: string | null) =>
    notify("item/started", { item: { type: "agentMessage", id: "msg", phase, text: "" } });
  const delta = (delta: string) => notify("item/agentMessage/delta", { itemId: "msg", delta });
  const complete = (text: string) =>
    notify("item/completed", {
      item: { type: "agentMessage", id: "msg", phase: "final_answer", text },
    });
  const end = () => notify("turn/completed", { turn: { id: "v", status: "completed" } });
  return { session, closed, notify, begin, delta, complete, end };
}

test("Codex rejects deltas for other threads, turns and items", () => {
  const t = turn();
  t.begin("final_answer");
  for (const changed of [{ threadId: "other" }, { turnId: "other" }, { itemId: "other" }]) {
    assert.throws(
      () => t.notify("item/agentMessage/delta", { itemId: "msg", delta: "wrong", ...changed }),
      { code: "invalid_cli_output" },
    );
  }
  assert.throws(t.end, { code: "invalid_cli_output" });
  assert.equal(t.closed(), false);
});

test("Codex streams stable text and reconciles any missing suffix exactly once", () => {
  for (const phase of ["partial_answer", "final_answer", null]) {
    const t = turn();
    t.begin(phase);
    const first = t.delta("now");
    assert.equal(first, phase ? "now" : undefined);
    const suffix = t.complete("now!");
    assert.equal((first ?? "") + (suffix ?? ""), "now!");
    t.end();
    assert.equal(t.closed(), true);
    assert.equal(t.session.finish().finish, "stop");
  }
});
