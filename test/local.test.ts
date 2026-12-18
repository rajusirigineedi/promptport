import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { settings } from "../src/core/config.ts";
import { isolated } from "../src/core/generate.ts";
import { providers } from "../src/providers/index.ts";

const exec = promisify(execFile);
const fixture = fileURLToPath(new URL("./fixtures/bridge.json", import.meta.url));

test("configuration rejects unsafe aliases and invalid resource limits", async () => {
  await isolated(async (dir) => {
    const file = join(dir, "bridge.json");
    const base = JSON.parse(await readFile(fixture, "utf8"));
    process.env.BRIDGE_CONFIG = file;
    delete process.env.BRIDGE_PORT;
    for (const change of [
      { port: 0 },
      { version: true },
      { maxConcurrent: 0 },
      { maxQueued: -1 },
      { models: {} },
      { models: { foo: { provider: "missing" } } },
      { models: { foo: { provider: "codex", model: "--override" } } },
      { models: { "admin/injected": { provider: "claude" } } },
      { models: { foo: { provider: "codex", command: "unexpected" } } },
    ]) {
      await writeFile(file, JSON.stringify({ ...base, ...change }));
      assert.throws(() => settings(providers));
    }
    await writeFile(file, JSON.stringify(base));
    assert.equal(settings(providers).models.size, 3);
  });
});

test("local token is private, persistent, and overridable", async () => {
  const configUrl = new URL("../src/core/config.ts", import.meta.url).href;
  await isolated(async (cwd) => {
    const check = async (env: NodeJS.ProcessEnv = {}) =>
      exec(
        process.execPath,
        [
          "--experimental-strip-types",
          "--disable-warning=ExperimentalWarning",
          "--input-type=module",
          "-e",
          "import {token} from " +
            JSON.stringify(configUrl) +
            "; const key=token(); console.log(key.length);",
        ],
        { cwd, env: { PATH: process.env.PATH, ...env } },
      );
    const file = join(cwd, ".local", "bridge.key");
    const first = await check();
    const saved = await readFile(file, "utf8");
    assert.equal(first.stdout.trim(), String(saved.trim().length));
    assert.ok(saved.trim().length >= 32);
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await stat(join(cwd, ".local"))).mode & 0o777, 0o700);
    await check();
    assert.equal(await readFile(file, "utf8"), saved);
    assert.equal((await check({ BRIDGE_TOKEN: "abcdefghijklmnop" })).stdout.trim(), "16");
    await assert.rejects(check({ BRIDGE_TOKEN: "bad" }));
  });
});
