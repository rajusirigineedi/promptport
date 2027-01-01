// Install the same tarball a user would receive. Keep the npm prefix, HOME,
// config, key, sockets and provider processes inside a disposable fixture.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import OpenAI from "openai";

const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "ppt-"));
const cwd = join(root, "app");
const prefix = join(root, "npm");
const cli = join(prefix, "bin", "promptport");
const fixture = resolve("test/fixtures/cli.mjs");
const env = {
  HOME: root,
  PATH: process.env.PATH,
  BRIDGE_CODEX_BIN: fixture,
  BRIDGE_GEMINI_BIN: fixture,
  BRIDGE_CLAUDE_BIN: fixture,
  BRIDGE_CURSOR_BIN: fixture,
  BRIDGE_COPILOT_BIN: fixture,
};

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const run = async (...args) => (await exec(cli, args, { cwd, env, timeout: 10_000 })).stdout;

async function withServer(args, ready, check) {
  const child = spawn(cli, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let output = "";
  const started = new Promise((resolve, reject) => {
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.includes(ready)) resolve(output);
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    closed.then(() => reject(new Error("Packaged command exited early: " + output)), reject);
  });
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Command failed to become ready")), 10_000);
    });
    await check(await Promise.race([started, deadline]));
  } finally {
    clearTimeout(timer);
    child.kill("SIGINT");
    const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
    const [code] = await closed;
    clearTimeout(kill);
    assert.equal(code, 0);
  }
}

async function smoke() {
  const { stdout } = await exec("npm", ["pack", "--json", "--pack-destination", root]);
  const [pkg] = JSON.parse(stdout);
  const paths = pkg.files.map((f) => f.path);
  assert.ok(
    paths.includes("dist/providers/deny-tools.toml") && paths.includes("bin/promptport.mjs"),
  );
  for (const file of paths) {
    assert.doesNotMatch(file, /(^|\/)\.|\.key$|\.sqlite|\.sock|\.env|\.pem$|node_modules/);
  }
  await exec("npm", [
    "install",
    "--global",
    "--prefix",
    prefix,
    "--offline",
    "--no-audit",
    "--no-fund",
    "--ignore-scripts",
    join(root, pkg.filename),
  ]);
  // Exercise the consumer install, independently of the checkout's devDependencies.
  const { stdout: tree } = await exec("npm", [
    "ls",
    "--global",
    "--prefix",
    prefix,
    "--offline",
    "--all",
    "--json",
  ]);
  const installed = JSON.parse(tree).dependencies[pkg.name];
  assert.deepEqual(
    Object.keys(installed.dependencies ?? {}),
    [],
    "Unexpected runtime dependencies",
  );
  await mkdir(cwd);
  await writeFile(join(cwd, "bridge.json"), "invalid config from unrelated project");
  env.BRIDGE_PORT = String(await freePort());
  assert.equal((await run("--version")).trim(), pkg.version);
  assert.match(await run("--help"), /promptport share/);
  await assert.rejects(run("token"));
  await assert.rejects(run("share", "--external", "http://dev.example.com"));
  await assert.rejects(run("share", "--model", "missing", "--external", "https://dev.example.com"));

  const baseURL = "http://127.0.0.1:" + env.BRIDGE_PORT + "/v1";
  const messages = [{ role: "user", content: "hello" }];
  await withServer(["start"], "Local token:", async (output) => {
    const apiKey = await run("token");
    assert.match(apiKey, /^[\w-]{43}$/);
    assert.ok(!output.includes(apiKey));
    const sdk = new OpenAI({ baseURL, apiKey, maxRetries: 0, timeout: 5000 });
    assert.deepEqual(
      (await sdk.models.list()).data.map((m) => m.id),
      ["codex", "claude", "gemini", "cursor", "copilot"],
    );
    for (const [model, expected] of [
      ["cursor", "Orange sky"],
      ["copilot", "Blue moon"],
    ]) {
      const response = await sdk.responses.create({ model, input: "hello" });
      assert.equal(response.output_text, expected);
    }
    for (const model of ["codex", "cursor", "copilot"]) {
      const chunks = await sdk.chat.completions.create({
        model,
        messages,
        stream: true,
        tools: [
          {
            type: "function",
            function: {
              name: "echo",
              parameters: { type: "object", properties: { word: { type: "string" } } },
            },
          },
        ],
        tool_choice: "required",
      });
      let proposed;
      for await (const chunk of chunks) proposed ??= chunk.choices[0]?.delta.tool_calls?.[0];
      assert.equal(proposed.function.name, "echo");
      assert.deepEqual(JSON.parse(proposed.function.arguments), { word: "orange" });
    }
    await mkdir(join(root, ".gemini"));
    await writeFile(
      join(root, ".gemini", "settings.json"),
      JSON.stringify({ security: { auth: { selectedType: "oauth-personal" } } }),
    );
    const result = await sdk.chat.completions.create({ model: "gemini", messages });
    assert.equal(result.choices[0].message.content, "Hello world");
    assert.equal(JSON.parse(await run("history", "status", "--json")).mode, "off");
    assert.match(await run("status"), /running/);
  });
  const localKey = await run("token");
  await run("up");
  try {
    assert.match((await exec(cli, ["status"], { cwd: root, env })).stdout, /running/);
    assert.equal(await run("token"), localKey);
    const port = await freePort();
    await withServer(
      ["share", "--external", "https://dev.example.com", "--port", String(port)],
      "Press Ctrl+C",
      async (output) => {
        assert.ok(output.includes("https://dev.example.com/v1") && !output.includes("ppt_test_"));
        const page = output.match(/http:\/\/127\.0\.0\.1:\d+\/setup\/[\w-]+/)[0];
        const reveal = await (await fetch(page)).text();
        const key = reveal.match(/<code>(ppt_test_[\w-]+)<\/code>/)[1];
        assert.notEqual(key, localKey);
        const post = (token) =>
          new Promise((resolve, reject) => {
            const req = request(
              {
                hostname: "127.0.0.1",
                port,
                method: "POST",
                path: "/v1/chat/completions",
                headers: {
                  host: "dev.example.com",
                  "x-forwarded-proto": "https",
                  "content-type": "application/json",
                  authorization: "Bearer " + token,
                },
              },
              (res) => {
                let data = "";
                res.on("data", (chunk) => (data += chunk));
                res.on("end", () => resolve({ data, status: res.statusCode }));
              },
            );
            req.on("error", reject);
            req.end(JSON.stringify({ model: "claude", messages, stream: true }));
          });
        assert.equal((await post(localKey)).status, 401);
        const answer = await post(key);
        assert.equal(answer.status, 200);
        assert.match(answer.data, /data: \[DONE\]/);
        assert.equal(
          (await fetch(baseURL + "/models", { headers: { authorization: "Bearer " + key } }))
            .status,
          401,
        );
      },
    );
    assert.match(await run("status"), /running/);
  } finally {
    await run("stop");
  }
  // A custom state folder can be longer than the OS limit for a Unix socket.
  env.PROMPTPORT_HOME = join(root, "a-long-project-path-".repeat(6), ".local");
  await run("up");
  try {
    assert.match((await exec(cli, ["status"], { cwd: root, env })).stdout, /running/);
    assert.notEqual(await run("token"), localKey);
  } finally {
    await run("stop");
  }
  assert.deepEqual(await readdir(cwd), ["bridge.json"]);
  console.log(
    "Installed CLI passed · local, history, SDK tools, Cursor, Copilot, Gemini policy, background control and external share",
  );
}
try {
  await smoke();
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
