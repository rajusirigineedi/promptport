import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { interpret, plan } from "../src/api/functions.ts";
import { service } from "../src/api/server.ts";
import { providers } from "../src/providers/index.ts";
import { settings } from "../src/core/config.ts";
import type { Generate } from "../src/core/types.ts";
import { isolated } from "../src/core/isolated.ts";
import { History } from "../src/history/store.ts";

process.env.BRIDGE_CONFIG = fileURLToPath(new URL("./fixtures/bridge.json", import.meta.url));
delete process.env.BRIDGE_PORT;
const config = { ...settings(providers), port: 0 };
const key = "for-function-tests-only";
const tool = {
  type: "function",
  function: {
    name: "lookup",
    description: "Fetch a book by ID",
    parameters: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: { id: { type: "integer", minimum: 1 }, format: { enum: ["short", "full"] } },
    },
  },
};
const request = {
  model: "claude",
  messages: [{ role: "user", content: "Find book 17." }],
  tools: [tool],
  tool_choice: "required",
  temperature: 0,
  max_tokens: 128,
};
const proposal = { call: { name: "lookup", arguments: { id: 17 } } };
const reply = (value: unknown) => ({ text: JSON.stringify(value), finish: "stop" as const });

test("forced and disabled calls honor the selection and reject invalid model proposals", () => {
  const p = plan({
    ...request,
    tools: [tool, { type: "function", function: { name: "other" } }],
    tool_choice: { type: "function", function: { name: "lookup" } },
  });
  assert.deepEqual([...p.allowed.keys()], ["lookup"]);
  const good = interpret(p, reply(proposal));
  assert.equal(good.tool_calls?.[0]?.function.arguments, '{"id":17}');
  for (const invalid of [
    { answer: "skip" },
    { ...proposal, answer: "also" },
    { call: { name: "other", arguments: {} } },
    ...[
      null,
      [],
      {},
      { id: "17" },
      { id: 0 },
      { id: 1.5 },
      { id: 1, format: "wrong" },
      { id: 2, extra: 1 },
    ].map((args) => ({ call: { name: "lookup", arguments: args } })),
  ])
    assert.throws(() => interpret(p, reply(invalid)), {
      code: "invalid_function_response",
      status: 502,
    });
  assert.throws(() => interpret(p, { ...reply(proposal), finish: "length" }));
  const none = plan({ ...request, tool_choice: "none" });
  assert.throws(() => interpret(none, reply(proposal)));
  assert.equal(interpret(none, reply({ answer: "No calls" })).content, "No calls");
});

test("function calls round-trip through streaming and non-streamed chat, recording only metrics", async () => {
  await isolated(async (dir) => {
    const history = new History(dir, { ...config.history, mode: "full" });
    const prompts: unknown[] = [];
    const generate: Generate = async (r, _signal, delta) => {
      assert.ok(!r.stream && r.json && r.noStore);
      const input = JSON.parse(r.messages[1]!.content);
      prompts.push(input);
      await delta("private JSON must stay hidden");
      const value = input.messages.at(-1).role === "tool" ? { answer: "Found it" } : proposal;
      return { ...reply(value), usage: { input: 11, output: 3 } };
    };
    const app = service(config, key, generate, { history });
    const url = "http://127.0.0.1:" + (await app.listen()) + "/v1/chat/completions";
    async function send(body: object) {
      const result = await fetch(url, {
        method: "POST",
        body: JSON.stringify(body),
        headers: {
          authorization: "Bearer " + key,
          "content-type": "application/json",
        },
      });
      assert.equal(result.status, 200);
      const raw = await result.text();
      assert.doesNotMatch(raw, /private JSON|"call":/);
      return raw;
    }
    try {
      const streamed = await send({
        ...request,
        stream: true,
        stream_options: { include_usage: true },
      });
      assert.ok(streamed.endsWith("data: [DONE]\n\n"));
      const events = streamed
        .trim()
        .split("\n\n")
        .slice(0, -1)
        .map((line) => JSON.parse(line.slice(6)));
      assert.equal(events[0].choices[0].delta.role, "assistant");
      const call = events[1].choices[0].delta.tool_calls[0];
      assert.equal(call.index, 0);
      assert.equal(call.function.name, "lookup");
      assert.deepEqual(JSON.parse(call.function.arguments), { id: 17 });
      assert.equal(events[2].choices[0].finish_reason, "tool_calls");
      assert.equal(events[3].usage.total_tokens, 14);
      const single = JSON.parse(await send(request)).choices[0];
      assert.equal(single.finish_reason, "tool_calls");
      assert.equal(single.message.content, null);
      const match = single.message.tool_calls[0];
      const follow = {
        model: "claude",
        messages: [
          ...request.messages,
          single.message,
          { role: "tool", tool_call_id: match.id, content: "Book 17" },
        ],
      };
      const answer = JSON.parse(await send(follow)).choices[0];
      assert.equal(answer.message.content, "Found it");
      assert.equal(answer.finish_reason, "stop");
      assert.match(await send({ ...follow, stream: true }), /"content":"Found it"/);
      assert.equal(prompts.length, 4);
      assert.deepEqual(prompts[2], { functions: [], messages: follow.messages });
      const row = history.get(1)!;
      assert.equal(row.messages, null);
      assert.equal(row.reply, null);
      assert.equal(row.input, 11);
      assert.equal(row.chunks, 1);
    } finally {
      await app.close();
      history.close();
    }
  });
});

test("invalid tools, mismatched results and malformed replies never produce a successful stream", async () => {
  let calls = 0;
  const app = service(config, key, async () => {
    calls++;
    return reply({ answer: "unexpected" });
  });
  const base = "http://127.0.0.1:" + (await app.listen()) + "/v1/";
  const send = (body: object, path = "chat/completions") =>
    fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify(body),
    });
  try {
    const message = interpret(plan(request), reply(proposal));
    const result = { role: "tool", tool_call_id: "wrong", content: "unknown" };
    for (const change of [
      { tools: [tool, tool] },
      { tools: [{ type: "custom" }] },
      { tool_choice: "maybe" },
      { tools: [{ type: "function", function: { name: "fn", strict: true } }] },
      { tool_choice: { type: "function", function: { name: "other" } } },
      { messages: [result] },
      { messages: [message] },
      { messages: [message, result] },
      { messages: [message, ...request.messages] },
      { response_format: { type: "json_object" } },
      { tools: [{ type: "function", function: { name: "fn", description: key } }] },
    ])
      assert.equal((await send({ ...request, ...change })).status, 400);
    assert.equal(
      (await send({ model: "codex", input: "Hello", tools: [tool] }, "responses")).status,
      400,
    );
    assert.equal(calls, 0);
    const invalid = await send({ ...request, stream: true });
    assert.equal(invalid.status, 502);
    assert.match(await invalid.text(), /invalid_function_response/);
    assert.equal(calls, 1);
  } finally {
    await app.close();
  }
});
