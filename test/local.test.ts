import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, link, symlink, unlink, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkDirectory, ensurePrivateFile, readPrivateText } from "../src/core/private-files.ts";
import { settings } from "../src/core/config.ts";
import { isolated } from "../src/core/isolated.ts";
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
    assert.equal(settings(providers).models.size, providers.size);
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

test("only private single-owner files may hold the local credential", () =>
  isolated(async (dir) => {
    const file = join(dir, "bridge.key");
    const alias = join(dir, "other.key");
    const value = "synthetic-test-value";
    ensurePrivateFile(file, value);
    assert.equal(readPrivateText(file, 128), value);
    assert.throws(() => readPrivateText(file, 2), /too large/);

    await chmod(file, 0o644);
    assert.throws(() => readPrivateText(file, 128), /private/);
    await chmod(file, 0o600);
    await link(file, alias);
    assert.throws(() => readPrivateText(file, 128), /private/);
    await unlink(alias);
    await symlink(file, alias);
    assert.throws(() => readPrivateText(alias, 128), /private/);
    assert.throws(() => ensurePrivateFile(alias, "replacement"), /private/);
    assert.equal(await readFile(file, "utf8"), value);

    await chmod(dir, 0o755);
    assert.throws(() => checkDirectory(dir), /private/);
  }));
