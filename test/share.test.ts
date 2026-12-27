import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { request } from "node:http";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { service } from "../src/api/server.ts";
import { settings } from "../src/core/config.ts";
import { providers } from "../src/providers/index.ts";
import { isolated } from "../src/core/isolated.ts";
import { httpsHost, startNgrok } from "../src/share/ngrok.ts";
import { Session, lifetime, requestLimit, restricted } from "../src/share/session.ts";
import { setupPage } from "../src/share/setup.ts";

process.env.BRIDGE_CONFIG = fileURLToPath(new URL("./fixtures/bridge.json", import.meta.url));
delete process.env.BRIDGE_PORT;
const defaults = settings(providers);
const host = "dev.example.com";
const text = { model: "codex", messages: [{ role: "user", content: "hello" }], temperature: 0 };
const models = "/v1/models";
const chat = "/v1/chat/completions";

test("a share accepts only its exact HTTPS host, key, model, and chat routes", async () => {
  const config = restricted(defaults, "codex", 0);
  const session = new Session();
  let generations = 0;
  const app = service(
    config,
    session.key,
    async () => {
      generations++;
      return { text: "OK", finish: "stop" };
    },
    { session },
  );
  const port = await app.listen();
  const send = (
    path = models,
    fields: Record<string, string | string[] | undefined> = {},
    body?: object,
  ) =>
    new Promise<{ status: number | undefined; data: string }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: body ? "POST" : "GET",
          headers: {
            host,
            "x-forwarded-proto": "https",
            authorization: "Bearer " + session.key,
            "content-type": "application/json",
            ...fields,
          },
        },
        (res) => {
          let data = "";
          res.on("data", (chunk) => (data += chunk));
          res.once("end", () => resolve({ status: res.statusCode, data }));
        },
      );
      req.on("error", reject);
      req.end(body && JSON.stringify(body));
    });
  try {
    assert.equal((await send()).status, 403);
    session.host = host;
    for (const fields of [
      { host: "other.example.com" },
      { "x-forwarded-proto": "http" },
      { "x-forwarded-proto": "https,http" },
      { "x-forwarded-host": "other.example.com" },
      { origin: "https://other.invalid" },
      { forwarded: "host=example.com" },
    ])
      assert.equal((await send(models, fields)).status, 403);
    assert.equal((await send(models, { "x-forwarded-proto": ["https", "https"] })).status, 400);
    assert.equal((await send(models, { authorization: "Bearer unrelated-local-key" })).status, 401);
    assert.equal((await send(models, { authorization: "" })).status, 401);
    for (const path of ["/health", "/v1/models/codex", "/v1/responses", "/setup", "/history"])
      assert.equal((await send(path)).status, 404);
    const list = await send(models, { "x-forwarded-host": host });
    assert.equal(list.status, 200);
    assert.deepEqual(
      JSON.parse(list.data).data.map((m: { id: string }) => m.id),
      ["codex"],
    );
    assert.equal((await send(chat, {}, { ...text, model: "claude" })).status, 404);
    assert.equal(
      (await send(chat, {}, { ...text, messages: [{ role: "user", content: session.key }] }))
        .status,
      400,
    );
    assert.equal(
      (await send(chat, {}, { ...text, messages: [{ role: "user", content: "a".repeat(200000) }] }))
        .status,
      413,
    );
    assert.equal(generations, 0);
    for (let i = 0; i < requestLimit; i++) assert.equal((await send(chat, {}, text)).status, 200);
    assert.equal((await send(chat, {}, text)).status, 429);
    assert.equal(generations, 12);
    session.host = "";
    assert.equal((await send()).status, 403);
  } finally {
    await app.close();
  }
});

test("share limits cannot raise tighter user settings, and expiry blocks late dispatch", (t) => {
  const cfg = restricted(
    { ...defaults, maxQueued: 0, timeoutMs: 4000, maxRequestBytes: 4096 },
    "claude",
    0,
  );
  assert.equal(cfg.maxQueued, 0);
  assert.equal(cfg.timeoutMs, 4000);
  assert.equal(cfg.maxRequestBytes, 4096);
  assert.equal(cfg.history.mode, "off");
  assert.throws(() => restricted(defaults, "unknown", 0));
  const start = Date.now();
  t.mock.method(Date, "now", () => start);
  const session = new Session();
  session.checkExpiry();
  t.mock.method(Date, "now", () => start + lifetime);
  assert.throws(() => session.reserve(), { code: "session_expired" });
});

test("the one-use key page stays on loopback and rejects forwarded and cross-site requests", async () => {
  const session = new Session();
  const controller = new AbortController();
  try {
    const url = await setupPage(session, controller.signal);
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/setup\//);
    for (const headers of [
      { "x-forwarded-proto": "https" },
      { origin: "https://dev.example.com" },
    ] as Record<string, string>[])
      assert.equal((await fetch(url, { headers })).status, 404);
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.ok((await res.text()).includes(session.key));
    await assert.rejects(fetch(url));
    const next = await setupPage(session, controller.signal);
    controller.abort();
    await assert.rejects(fetch(next));
  } finally {
    controller.abort();
  }
});

test("external tunnels require a bare HTTPS origin", () => {
  assert.equal(httpsHost("https://dev.example.com/"), host);
  for (const invalid of [
    "127.0.0.1",
    "http://example.com",
    "https://localhost",
    "https://127.0.0.1",
    "https://user@dev.example.com",
    "https://dev.example.com:9001",
    "https://dev.example.com/v1",
    "https://dev.example.com/?secret",
  ])
    assert.throws(() => httpsHost(invalid));
});

test(
  "ngrok runs with inspection off, accepts its own domain and reports agent exit safely",
  { timeout: 5000 },
  async () => {
    await isolated(async (dir) => {
      const file = join(dir, "fake-ngrok");
      process.env.BRIDGE_NGROK_BIN = file;
      process.env.BRIDGE_TOKEN = "local-test";
      const controller = new AbortController();
      try {
        await writeFile(
          file,
          `#!/usr/bin/env node
if(process.env.BRIDGE_TOKEN || process.argv[3] !== "http://127.0.0.1:8181" || !process.argv.includes("--inspect=false")) process.exit(2);
console.log('{"msg":"started tunnel","url":"https://test.ngrok-free.app"}');
console.error("ERR_NGROK_1234 account details");
setTimeout(()=>process.exit(1),100);`,
          { mode: 0o700 },
        );
        const done = once(controller.signal, "abort");
        assert.equal(await startNgrok(8181, controller), "test.ngrok-free.app");
        await done;
        assert.equal(controller.signal.reason.message, "ERR_NGROK_1234");
        await writeFile(
          file,
          `#!/usr/bin/env node
console.log('{"msg":"started tunnel","url":"https://invalid.example.com"}');`,
        );
        await assert.rejects(startNgrok(8181, new AbortController()), /Unexpected ngrok hostname/);
      } finally {
        controller.abort();
        delete process.env.BRIDGE_NGROK_BIN;
      }
    });
  },
);
