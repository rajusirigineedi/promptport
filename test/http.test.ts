import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request as httpRequest } from "node:http";
import { service } from "../src/api/server.ts";
import { isolated } from "../src/core/isolated.ts";
import { generator } from "../src/core/generate.ts";
import { settings } from "../src/core/config.ts";
import { providers } from "../src/providers/index.ts";
import type { Settings } from "../src/core/types.ts";

const localToken = "local-only-test-token";
const headers = { authorization: "Bearer " + localToken, "content-type": "application/json" };
const chat = "/v1/chat/completions";
const responses = "/v1/responses";
const ask = (content: string, model = "codex") => ({
  model,
  messages: [{ role: "user", content }],
});
let base = "";
let app: ReturnType<typeof service>;
let cfg: Settings;
const testProviders = new Map(providers);
// Only exercise the Gemini config flow with a temporary fixture, never a real account.
testProviders.set("gemini", { ...providers.get("gemini")!, check: undefined });

before(async () => {
  delete process.env.BRIDGE_CONFIG;
  delete process.env.BRIDGE_PORT;
  const file = fileURLToPath(new URL("./fixtures/cli.mjs", import.meta.url));
  for (const name of providers.keys()) process.env["BRIDGE_" + name.toUpperCase() + "_BIN"] = file;
  for (const key of [
    "BRIDGE_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "GEMINI_API_KEY",
    "CODEX_API_KEY",
    "CURSOR_API_KEY",
    "COPILOT_GITHUB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "COPILOT_PROVIDER_API_KEY",
    "COPILOT_PROVIDER_BASE_URL",
    "COPILOT_ALLOW_ALL",
  ])
    process.env[key] = "do-not-leak";
  process.env.BRIDGE_CONFIG = fileURLToPath(new URL("./fixtures/bridge.json", import.meta.url));
  const defaults = settings(testProviders);
  cfg = {
    ...defaults,
    port: 0,
    maxRequestBytes: 4096,
    maxOutputBytes: 65536,
    timeoutMs: 5000,
    models: new Map([...defaults.models, ["pinned", { provider: "codex", model: "trusted-v2" }]]),
  };
  app = service(cfg, localToken, generator(cfg, testProviders));
  base = "http://127.0.0.1:" + (await app.listen());
});
after(async () => app.close());
const post = (path: string, body: unknown, url = base) =>
  fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) });
const body = async (res: Response) => (await res.json()) as any;

async function frames(res: Response) {
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /event-stream/);
  return (await res.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => {
      const data = line.slice(6);
      return data === "[DONE]" ? data : JSON.parse(data);
    });
}

test("token, Host, Origin, proxy headers, methods and endpoint checks", async () => {
  assert.equal((await fetch(base + "/health")).status, 401);
  assert.equal(
    (await fetch(base + "/health", { headers: { authorization: "Bearer wrong" } })).status,
    401,
  );
  assert.equal(
    (await fetch(base + "/health", { headers: { ...headers, origin: "https://bad.invalid" } }))
      .status,
    403,
  );
  assert.equal(
    (await fetch(base + "/health", { headers: { ...headers, "x-forwarded-for": "::1" } })).status,
    403,
  );
  const status = await new Promise((resolve) =>
    httpRequest(base + "/health", { headers: { ...headers, host: "example.invalid" } }, (r) => {
      r.resume();
      resolve(r.statusCode);
    }).end(),
  );
  assert.equal(status, 403);
  assert.equal((await fetch(base + "/health", { headers })).status, 200);
  assert.equal((await fetch(base + chat, { headers })).status, 405);
  assert.equal((await post("/v1/embeddings", {})).status, 404);
});

test("models endpoints expose aliases and accept configured pins", async () => {
  const list = await body(await fetch(base + "/v1/models", { headers }));
  assert.deepEqual(
    list.data.map((m: { id: string }) => m.id),
    ["codex", "claude", "gemini", "cursor", "copilot", "pinned"],
  );
  assert.equal((await body(await fetch(base + "/v1/models/codex", { headers }))).owned_by, "codex");
  const result = await body(await post(chat, ask("model", "pinned")));
  assert.equal(result.model, "pinned");
  assert.equal(result.choices[0].message.content, "trusted-v2");
});

test("input validation rejects unsupported or untrusted fields before spawning", async () => {
  const bad: [unknown, number][] = [
    [null, 400],
    [{}, 400],
    [{ ...ask("ok"), messages: [] }, 400],
    [ask(" "), 400],
    [ask("x", "--anything"), 404],
    [{ ...ask("ok"), model: "constructor" }, 404],
    [{ ...ask("ok"), n: 2 }, 400],
    [{ ...ask("ok"), stream: "yes" }, 400],
    [{ ...ask("ok"), temperature: 0 }, 400],
    [{ ...ask("ok"), tools: [{}] }, 400],
    [{ ...ask("ok"), store: true }, 400],
    [{ ...ask("ok"), stream_options: { include_usage: true } }, 400],
    [{ model: "codex", messages: [{ role: "tool", content: "x" }] }, 400],
    [{ model: "codex", messages: [{ role: "user", content: [{ type: "image_url" }] }] }, 400],
    [ask("🐋".repeat(1100)), 413],
  ];
  for (const [v, status] of bad) {
    const res = await post(chat, v);
    assert.equal(res.status, status);
    assert.ok((await body(res)).error.code);
  }
  assert.equal(
    (await post(responses, { model: "codex", input: "hello", previous_response_id: "resp_123" }))
      .status,
    400,
  );
  assert.equal((await fetch(base + chat, { headers, method: "POST", body: "{" })).status, 400);
  assert.equal(
    (
      await fetch(base + chat, {
        headers: { ...headers, "content-type": "text/plain" },
        method: "POST",
        body: "{}",
      })
    ).status,
    415,
  );
});

test("separate user, assistant, developer, system turns survive stdin, escaped @ and shell syntax", async () => {
  const messages = [
    { role: "system", content: "policy" },
    { role: "developer", content: "context" },
    { role: "user", content: "never-on-command-line @/etc/hosts $(echo hello) \n' --help" },
    { role: "assistant", content: "I see." },
    { role: "user", content: "inspect" },
  ];
  const result = await body(await post(chat, { model: "codex", messages }));
  assert.deepEqual(JSON.parse(result.choices[0].message.content), messages);
});

for (const [model, answer, tokens] of [
  ["codex", "Works 🐋", 11],
  ["claude", "Good morning", 8],
  ["gemini", "Hello world", 8],
  ["cursor", "Orange sky", 9],
  ["copilot", "Blue moon", 13],
] as const) {
  test(model + " subprocess round trip, Chat Completions and SSE usage trailer", async () => {
    const normal = await body(await post(chat, ask("hello", model)));
    assert.equal(normal.choices[0].message.content, answer);
    assert.equal(normal.object, "chat.completion");
    assert.equal(normal.usage.total_tokens, tokens);
    const rows = await frames(
      await post(chat, {
        ...ask("hello", model),
        stream: true,
        stream_options: { include_usage: true },
      }),
    );
    assert.equal(rows.pop(), "[DONE]");
    assert.equal(rows.pop().usage.total_tokens, tokens);
    assert.equal(rows.at(-1).choices[0].finish_reason, "stop");
    assert.equal(rows[0].choices[0].delta.role, "assistant");
    assert.equal(new Set(rows.map((x) => x.id)).size, 1);
    assert.equal(rows.map((x) => x.choices[0].delta.content).join(""), answer);
  });
}

test("Responses text and typed SSE with input parts and instructions", async () => {
  const normal = await body(
    await post(responses, { model: "codex", input: "inspect", instructions: "prefix" }),
  );
  assert.equal(normal.object, "response");
  assert.equal(normal.status, "completed");
  assert.deepEqual(JSON.parse(normal.output[0].content[0].text), [
    { role: "developer", content: "prefix" },
    { role: "user", content: "inspect" },
  ]);
  const rows = await frames(
    await post(responses, {
      model: "claude",
      stream: true,
      store: false,
      input: [{ role: "user", content: [{ type: "input_text", text: "hello" }] }],
    }),
  );
  assert.equal(rows[0].type, "response.created");
  assert.ok(rows.every((x, i) => x.sequence_number === i));
  const joined = rows
    .filter((x) => x.type === "response.output_text.delta")
    .map((x) => x.delta)
    .join("");
  assert.equal(joined, "Good morning");
  assert.equal(rows.at(-1).type, "response.completed");
  assert.equal(rows.at(-1).response.output[0].content[0].text, joined);
});

test("JSON object validation takes place before streaming any bytes", async () => {
  const ok = await body(
    await post(chat, { ...ask("json"), response_format: { type: "json_object" } }),
  );
  assert.deepEqual(JSON.parse(ok.choices[0].message.content), { ok: true });
  const invalid = await post(responses, {
    model: "claude",
    input: "bad",
    stream: true,
    text: { format: { type: "json_object" } },
  });
  assert.equal(invalid.status, 502);
  assert.equal((await body(invalid)).error.code, "invalid_json_response");
});

test("output failures are classified and sensitive diagnostics stay local", async () => {
  for (const [prompt, code] of Object.entries({
    truncated: "invalid_cli_output",
    tool: "unexpected_tool",
    error: "provider_rate_limit",
    big: "output_too_large",
    broken: "invalid_cli_output",
  })) {
    const r = await post(chat, { ...ask(prompt), stream: true });
    assert.equal(r.status, prompt === "error" ? 429 : 502);
    const value = await body(r);
    assert.equal(value.error.code, code);
    assert.ok(!JSON.stringify(value).includes("do not reveal"));
  }
});

test("midstream failures carry no success marker", async () => {
  const rows = await frames(await post(chat, { ...ask("partial-error", "gemini"), stream: true }));
  assert.equal(rows.at(-1).error.code, "provider_error");
  assert.ok(!JSON.stringify(rows).includes("sensitive"));
  assert.ok(!rows.includes("[DONE]"));
});

test("a timed-out CLI is reaped and releases its queue slot", async () => {
  const config = { ...cfg, maxConcurrent: 1, timeoutMs: 700 };
  const instance = service(config, localToken, generator(config, testProviders));
  const url = "http://127.0.0.1:" + (await instance.listen());
  try {
    const failure = await post(chat, ask("hang", "gemini"), url);
    assert.equal(failure.status, 504);
    assert.equal((await post(chat, ask("ok", "gemini"), url)).status, 200);
  } finally {
    await instance.close();
  }
});

for (const model of ["gemini", "codex", "cursor", "copilot"])
  test("disconnect kills " + model + " even when it ignores SIGTERM", async () => {
    const response = await post(chat, { ...ask("disconnect", model), stream: true });
    const reader = response.body!.getReader();
    let text = "";
    while (!text.match(/"content":"(\d+)"/)) {
      const { done, value } = await reader.read();
      assert.equal(done, false);
      text += new TextDecoder().decode(value);
    }
    const pid = Number(text.match(/"content":"(\d+)"/)![1]);
    await reader.cancel();
    for (let i = 0; i < 35; i++) {
      await wait(50);
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
    }
    assert.fail("CLI survived client cancellation");
  });

for (const [model, first, answer] of [
  ["codex", "Works ", "Works 🐋"],
  ["claude", "Good ", "Good morning"],
  ["gemini", "Hello ", "Hello world"],
  ["cursor", "Orange ", "Orange sky"],
  ["copilot", "Blue ", "Blue moon"],
] as const) {
  for (const path of [chat, responses]) {
    test(model + " delivers real text before generation can finish on " + path, async () => {
      await isolated(async (dir) => {
        const release = join(dir, "continue");
        const input = "gate:" + release;
        const payload = path === chat ? ask(input, model) : { model, input };
        const response = await post(path, { ...payload, stream: true });
        assert.equal(response.status, 200);
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = "";
        let text = "";
        let released = false;
        let finished = false;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const lines = (buffer + value).split("\n");
            buffer = lines.pop()!;
            for (const line of lines) {
              if (!line.startsWith("data: ")) continue;
              if (line === "data: [DONE]") {
                finished = true;
                continue;
              }
              const row = JSON.parse(line.slice(6));
              assert.ok(!row.error && row.type !== "error");
              if (row.type === "response.completed") {
                assert.equal(row.response.output[0].content[0].text, text);
                finished = true;
              }
              const delta =
                path === chat
                  ? row.choices[0]?.delta.content
                  : row.type === "response.output_text.delta"
                    ? row.delta
                    : undefined;
              if (!delta) continue;
              assert.ok(!finished);
              text += delta;
              if (!released) {
                assert.equal(text, first);
                await writeFile(release, "go");
                released = true;
              }
            }
          }
          assert.ok(released && finished);
          assert.equal(text, answer);
        } finally {
          await reader.cancel();
        }
      });
    });
  }
}

test("Codex uses the configured upstream model for live streams", async () => {
  const rows = await frames(await post(chat, { ...ask("model", "pinned"), stream: true }));
  assert.equal(rows[1].choices[0].delta.content, "trusted-v2");
});

for (const prompt of ["partial-error", "mismatch"]) {
  test("Codex " + prompt + " terminates a partial response without a successful end", async () => {
    for (const path of [chat, responses]) {
      const params = path === chat ? ask(prompt) : { model: "codex", input: prompt };
      const rows = await frames(await post(path, { ...params, stream: true }));
      const msg = JSON.stringify(rows);
      assert.ok(
        !msg.includes("sensitive") && !msg.includes("private") && !msg.includes("conflicting"),
      );
      assert.ok(!rows.includes("[DONE]") && !rows.some((r) => r.type === "response.completed"));
      const last = rows.at(-1);
      assert.equal(
        (last.error ?? last).code,
        prompt === "mismatch" ? "invalid_cli_output" : "provider_error",
      );
    }
  });
}

test("ambiguous authentication, payload and proxy headers fail before generation", async () => {
  const cases: [string, string | string[], number][] = [
    ["Authorization", [headers.authorization, headers.authorization], 400],
    ["Content-Type", ["application/json", "application/json"], 400],
    ["Content-Encoding", ["identity", "identity"], 400],
    ["Via", "local-proxy", 403],
    ["X-Forwarded", "local-proxy", 403],
  ];
  for (const [field, value, expected] of cases) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = httpRequest(
        base + chat,
        {
          method: "POST",
          headers: { ...headers, [field]: value },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode);
        },
      );
      req.on("error", reject);
      req.end(JSON.stringify(ask("sample")));
    });
    assert.equal(status, expected, field);
  }
});

test("local credentials are rejected before the provider sees any prompt", async () => {
  const parts = [localToken.slice(0, 5), localToken.slice(5)].map((text) => ({
    type: "text",
    text,
  }));
  const prompts = [
    { model: "codex", messages: [{ role: "user", content: parts }] },
    { model: "claude", instructions: localToken, input: "hello" },
    { model: "gemini", input: localToken },
  ];
  for (const data of prompts) {
    const response = await post("messages" in data ? chat : responses, data);
    assert.equal(response.status, 400);
    assert.ok(!(await response.text()).includes(localToken));
  }
});

test("Copilot sign-in failures use the CLI exit diagnostic without exposing it", async () => {
  const res = await post(chat, { ...ask("login-required", "copilot"), stream: true });
  assert.equal(res.status, 503);
  const { error } = await body(res);
  assert.equal(error.code, "provider_auth_required");
  assert.doesNotMatch(error.message, /Private/);
});

for (const model of ["cursor", "copilot"]) {
  test(model + " validates structured results before sending them", async () => {
    const rows = await frames(
      await post(chat, {
        ...ask("json", model),
        stream: true,
        response_format: { type: "json_object" },
      }),
    );
    assert.deepEqual(
      rows
        .slice(0, -1)
        .map((r) => r.choices[0]?.delta?.content)
        .filter(Boolean),
      ['{"ok":true}'],
    );
    const bad = await post(chat, {
      ...ask("hello", model),
      stream: true,
      response_format: { type: "json_object" },
    });
    assert.equal(bad.status, 502);
    assert.equal((await body(bad)).error.code, "invalid_json_response");
  });
}
