import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  chmodSync,
  symlinkSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { control } from "../src/control.ts";
import { service } from "../src/api/server.ts";
import { settings } from "../src/core/config.ts";
import { BridgeError } from "../src/core/errors.ts";
import { isolated } from "../src/core/isolated.ts";
import type { Generate, HistoryMode } from "../src/core/types.ts";
import { providers } from "../src/providers/index.ts";
import { History } from "../src/history/store.ts";
import { clean, View } from "../src/history/view.ts";
import { live, replayBody } from "../src/history/replay.ts";

const fixture = fileURLToPath(new URL("./fixtures/bridge.json", import.meta.url));
const cli = fileURLToPath(new URL("../src/main.ts", import.meta.url));
const secret = "only-for-history-tests";
const usage = { input: 52, output: 15, cached: 9, reasoning: 8 };
const chat = (content: string) => ({ model: "codex", messages: [{ role: "user", content }] });
const tags = { "x-promptport-project": "my-app", "x-promptport-conversation": "session.23" };
const generate: Generate = async (req, _signal, onText, start) => {
  start?.(0);
  const msg = req.messages.at(-1)!.content;
  if (msg === "limit") return { text: "cut short", finish: "length" };
  if (msg === "cancel") throw new BridgeError(499, "client_closed", "Disconnected");
  const text = req.json ? '{"valid":true}' : "a reply to " + msg;
  if (req.stream) {
    await onText(text.slice(0, 3));
    if (msg === "fail") throw new BridgeError(502, "provider_error", "sensitive diagnostic");
    await onText(text.slice(3));
  }
  return { text, finish: "stop", upstream: "test-model-2", usage };
};

process.env.BRIDGE_CONFIG = fixture;
delete process.env.BRIDGE_PORT;
delete process.env.PROMPTPORT_HOME;
const config = settings(providers);
const call = promisify(execFile);

async function setup(
  root: string,
  mode: HistoryMode = "off",
  fake: Generate = generate,
  maxEntries = 2000,
) {
  const dir = join(root, ".local");
  mkdirSync(dir, { mode: 0o700 });
  const options = { mode, retentionDays: 30, maxEntries };
  const recorder = new History(dir, options);
  const view = new History(dir, options);
  const app = service({ ...config, port: 0, history: options }, secret, fake, {
    history: recorder,
  });
  const port = await app.listen();
  async function post(data: object, extra: Record<string, string> = {}) {
    const path = "input" in data ? "/responses" : "/chat/completions";
    const res = await fetch("http://127.0.0.1:" + port + "/v1" + path, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + secret, ...extra },
      body: JSON.stringify(data),
    });
    return {
      status: res.status,
      requestId: res.headers.get("x-request-id"),
      text: await res.text(),
    };
  }
  const run = async (...args: string[]) =>
    (
      await call(
        process.execPath,
        [
          "--experimental-strip-types",
          "--disable-warning=ExperimentalWarning",
          cli,
          "history",
          ...args,
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            BRIDGE_TOKEN: secret,
            BRIDGE_CONFIG: fixture,
            BRIDGE_PORT: String(port),
          },
        },
      )
    ).stdout;
  const close = async () => {
    await app.close();
    recorder.close();
    view.close();
  };
  return { dir, recorder, view, post, run, close, port };
}

function check(
  name: string,
  body: (ctx: Awaited<ReturnType<typeof setup>>) => Promise<void>,
  mode: HistoryMode = "off",
  fake?: Generate,
  max?: number,
) {
  test(name, () =>
    isolated(async (root) => {
      const ctx = await setup(root, mode, fake, max);
      try {
        await body(ctx);
      } finally {
        await ctx.close();
      }
    }),
  );
}

test("legacy configuration defaults to disabled and rejects invalid history settings", () =>
  isolated(async (dir) => {
    assert.deepEqual(config.history, { mode: "off", retentionDays: 30, maxEntries: 2000 });
    const raw = JSON.parse(readFileSync(fixture, "utf8"));
    const file = join(dir, "test.json");
    process.env.BRIDGE_CONFIG = file;
    try {
      for (const history of [
        null,
        { mode: true },
        { maxEntries: null },
        { mode: "on" },
        { retentionDays: 0 },
        { maxEntries: 0.5 },
        { uri: "/public" },
      ]) {
        writeFileSync(file, JSON.stringify({ ...raw, history }));
        assert.throws(() => settings(providers), /history/);
      }
    } finally {
      process.env.BRIDGE_CONFIG = fixture;
    }
  }));

check(
  "disabled writes nothing and client headers cannot enable history",
  async ({ post, view, dir }) => {
    assert.equal((await post(chat("hi"), { "x-promptport-history": "full" })).status, 200);
    assert.equal(view.stats().totals.requests, 0);
    assert.deepEqual(readdirSync(dir), []);
    view.setMode("metrics");
    assert.equal(statSync(join(dir, "history.mode")).mode & 0o777, 0o600);
    await post(chat("nocopy"), {
      ...tags,
      "x-promptport-history": "full",
      "x-private-header": "silently-ignore",
    });
    assert.equal(view.list().length, 1);
    const row = view.get(1)!;
    assert.equal(row.input, 52);
    assert.equal(row.preview, null);
    assert.equal(row.reply, null);
    assert.equal(row.messages, null);
    assert.equal(row.project, "my-app");
    assert.equal(statSync(view.file).mode & 0o777, 0o600);
    assert.throws(() => replayBody(row, row.model), /no saved messages/);
    view.setMode("default");
    await post(chat("another"));
    assert.equal(view.stats().totals.requests, 1);
    for (const file of readdirSync(dir)) {
      const data = readFileSync(join(dir, file)).toString("utf8");
      assert.doesNotMatch(data, /nocopy|a reply to|silently-ignore|only-for-history-tests/);
    }
  },
);

check(
  "request opt-out, store:false, sensitive text and validation restrict capture",
  async ({ post, view }) => {
    for (const policy of ["off", "invalid"])
      await post(chat("ignored"), { "x-promptport-history": policy });
    assert.equal((await post(chat("ignored"), { authorization: "Bearer wrong" })).status, 401);
    assert.equal((await post({ model: "codex", messages: [] })).status, 400);
    await post({ model: "claude", input: "hidden", store: false });
    await post(chat("hidden"), { "x-promptport-history": "metrics" });
    const rejected = await post(chat("token " + secret));
    assert.equal(rejected.status, 400);
    assert.ok(!rejected.text.includes(secret));
    assert.equal(view.list().length, 2);
    for (const e of view.list()) {
      const detail = view.get(e.id)!;
      assert.equal(detail.messages, null);
      assert.equal(detail.reply, null);
      assert.equal(detail.preview, null);
      assert.equal(detail.project, null);
    }
    assert.equal(view.list({ search: "hidden" }).length, 0);
  },
  "full",
);

check(
  "full mode persists normalized messages, streamed timing, tags and usage across connections",
  async ({ post, view, recorder }) => {
    view.setMode("full");
    const data = {
      model: "claude",
      instructions: "stay brief",
      input: [{ role: "user", content: [{ type: "input_text", text: 'A "quoted" word' }] }],
      stream: true,
    };
    const res = await post(data, tags);
    assert.match(res.text, /response.completed/);
    recorder.close();
    const row = view.get(1)!;
    assert.equal(row.requestId, res.requestId);
    assert.equal(row.provider, "claude");
    assert.equal(row.upstream, "test-model-2");
    assert.equal(row.route, "responses");
    assert.equal(row.queueMs, 0);
    assert.equal(row.chunks, 2);
    assert.ok(row.firstMs !== null && row.firstMs <= row.durationMs);
    assert.deepEqual(row.messages, [
      { role: "developer", content: "stay brief" },
      { role: "user", content: 'A "quoted" word' },
    ]);
    assert.equal(row.reply, 'a reply to A "quoted" word');
    assert.equal(row.preview, 'A "quoted" word');
    assert.equal(row.status, "ok");
    await post(chat("other"));
    assert.equal(view.get(2)!.firstMs, null);
    assert.equal(view.get(2)!.chunks, 0);
    assert.equal(view.list({ search: "user" }).length, 0);
    assert.equal(view.list({ search: "' OR 1=1 --" }).length, 0);
    assert.equal(
      view.list({
        search: '"QUOTED"',
        conversation: "session.23",
        project: "my-app",
        model: "claude",
        days: 1,
      }).length,
      1,
    );
    assert.equal(view.list({ search: "reply to" }).length, 2);
    assert.equal(view.list({}, 1, 1)[0]!.id, 1);
    const { totals, models } = view.stats();
    assert.equal(models.length, 2);
    assert.equal(totals.requests, 2);
    assert.equal(totals.avgFirst, row.firstMs);
    for (const name of ["input", "output", "reasoning", "cached"] as const)
      assert.equal(totals[name], usage[name] * 2);
  },
);

check(
  "a thread with no project stays separate from projects using the same conversation label",
  async ({ post, view }) => {
    const conversation = tags["x-promptport-conversation"];
    await post(chat("no project"), { "x-promptport-conversation": conversation });
    await post(chat("another project"), tags);
    const untagged = { conversation, project: null };
    assert.deepEqual(
      view.list(untagged).map((entry) => entry.preview),
      ["no project"],
    );
    assert.equal(view.stats(untagged).totals.requests, 1);
    assert.equal(view.list({ conversation }).length, 2);
  },
  "full",
);

check(
  "failed streams retain no partial reply or diagnostic, and distinguish cancelled and truncated attempts",
  async ({ post, view }) => {
    const failed = await post({ ...chat("fail"), stream: true });
    assert.equal(failed.status, 200);
    const err = view.get(1)!;
    assert.equal(err.http, 200);
    assert.equal(err.code, "provider_error");
    assert.equal(err.reply, null);
    assert.equal(err.chunks, 1);
    assert.doesNotMatch(JSON.stringify(err), /sensitive diagnostic/);
    await post(chat("limit"));
    await post(chat("cancel"));
    assert.equal(view.list({ status: "cancelled" })[0]!.http, 499);
    assert.equal(view.list({ status: "incomplete" })[0]!.input, null);
    const { totals: t } = view.stats();
    assert.deepEqual([t.errors, t.cancelled, t.incomplete, t.reported, t.ok], [1, 1, 1, 0, 0]);
  },
  "full",
);

check(
  "retention uses start time, caps rows, and cascades deletion to transcripts",
  async ({ post, view }) => {
    for (const msg of ["one", "two", "three"]) await post(chat(msg));
    assert.deepEqual(
      view.list().map((r) => r.id),
      [3, 2],
    );
    const row = view.get(2)!;
    const { id, preview, ...fields } = row;
    view.append({ ...fields, requestId: "expired", started: Date.now() - 32 * 86400000 });
    assert.equal(view.list().length, 2);
    assert.equal(view.get(4), undefined);
    view.remove(id);
    assert.equal(view.get(id), undefined);
    assert.equal(view.clear(), 1);
    const db = new DatabaseSync(view.file, { readOnly: true });
    try {
      assert.equal(db.prepare("SELECT count(*) n FROM transcripts").get()?.n, 0);
    } finally {
      db.close();
    }
    await post(chat("fresh"));
    assert.ok(view.list()[0]!.id > 4);
  },
  "full",
  generate,
  2,
);

check(
  "insecure database permissions cannot break a successful HTTP reply",
  async ({ post, dir }) => {
    const file = join(dir, "history.sqlite");
    writeFileSync(file, "");
    chmodSync(file, 0o644);
    const logs: unknown[] = [];
    const log = console.error;
    try {
      console.error = (s) => logs.push(s);
      const res = await post(chat("never-log-this"));
      assert.equal(res.status, 200);
      assert.match(res.text, /a reply to/);
      assert.equal(statSync(file).size, 0);
      assert.equal(logs.length, 1);
      assert.doesNotMatch(JSON.stringify(logs), /never-log-this|only-for-history-tests/);
    } finally {
      console.error = log;
    }
  },
  "full",
);

check(
  "CLI lists, inspects, replays offline, and requires confirmation for deletion",
  async ({ run, post, view }) => {
    assert.match(await run("on"), /plaintext/);
    await post(chat("hello"));
    assert.equal(JSON.parse(await run("list", "--json"))[0].preview, "hello");
    assert.equal(JSON.parse(await run("show", "1", "--json")).reply, "a reply to hello");
    assert.equal((await run("replay", "1")).trim(), "a reply to hello");
    await assert.rejects(run("replay", "1", "--model", "claude"), /--live/);
    assert.equal(view.list().length, 1);
    await assert.rejects(run("clear"), /requires --yes/);
    await assert.rejects(run("clear", "--yes", "--model", "claude"), /filters/);
    assert.equal(JSON.parse(await run("stats", "--json")).totals.input, 52);
    assert.match(await run("delete", "1", "--yes"), /Deleted 1/);
    assert.equal(view.stats().totals.requests, 0);
    assert.equal(existsSync(join(view.file, "..", "bridge.key")), false);
  },
);

check(
  "explicit live replay uses local authenticated chat and Responses routes with stream or JSON flags",
  async ({ post, run, view, port, dir }) => {
    const close = await control(port, () => {}, dir);
    try {
      for (const stream of [false, true]) {
        for (const route of ["chat", "responses"]) {
          const body =
            route === "chat"
              ? {
                  ...chat("hello"),
                  stream,
                  ...(stream
                    ? { stream_options: { include_usage: true } }
                    : { response_format: { type: "json_object" } }),
                }
              : { model: "codex", instructions: "be brief", input: "hello", stream };
          await post(body, tags);
          const orig = view.get(view.list()[0]!.id)!;
          const res = await run("replay", String(orig.id), "--live", "--model", "claude");
          assert.equal(res.trim(), orig.reply);
          const replay = view.get(orig.id + 1)!;
          assert.equal(replay.replayOf, orig.id);
          assert.equal(replay.model, "claude");
          for (const key of [
            "route",
            "stream",
            "json",
            "includeUsage",
            "messages",
            "project",
            "conversation",
          ] as const)
            assert.deepEqual(replay[key], orig[key]);
        }
      }
      await assert.rejects(
        live({ ...view.get(1)!, provider: "other" }, { ...config, port }),
        /Provider changed/,
      );
    } finally {
      close();
    }
    const count = view.list().length;
    await assert.rejects(run("replay", "1", "--live"), /No bridge responded/);
    assert.equal(view.list().length, count);
  },
  "full",
);

test("terminal output cannot emit provider escape sequences or bidi overrides", () => {
  const msg = "\u001b[31mred\u001b[0m\n\u202eright\u001b]52;c;test\u0007";
  assert.equal(clean(msg), "red\nright");
  assert.equal(new View(84, false).line(msg.repeat(40)).includes("\u001b"), false);
});

check(
  "search picks up new matching requests from the bridge and deletions from the viewer",
  async ({ view, post }) => {
    const filter = { search: "query-92" };
    assert.equal(view.stats(filter).totals.requests, 0);
    await post(chat("query-92 first"));
    assert.equal(view.stats(filter).totals.requests, 1);
    await post(chat("query-92 second"));
    assert.equal(view.list(filter).length, 2);
    view.remove(1);
    assert.deepEqual(
      view.list(filter).map((row) => row.id),
      [2],
    );
  },
  "full",
);

test("changing recording mode during a request can only reduce what gets saved", () =>
  isolated(async (root) => {
    let update: () => void;
    const ctx = await setup(root, "full", async (...args) => {
      update();
      return generate(...args);
    });
    try {
      const { view, post } = ctx;
      update = () => view.setMode("metrics");
      await post(chat("private"));
      assert.equal(view.get(1)?.messages, null);
      update = () => view.setMode("full");
      await post(chat("still private"));
      assert.equal(view.get(2)?.messages, null);
      update = () => view.setMode("off");
      await post(chat("do not record"));
      assert.equal(view.stats().totals.requests, 2);
    } finally {
      await ctx.close();
    }
  }));

check(
  "CLI rejects scoped mode changes, and demo keeps existing history untouched",
  async ({ run, view }) => {
    await assert.rejects(run("on", "--project", "bot"), /filters/);
    await assert.rejects(run("clear", "--yes", "--project", ""), /filters/);
    const preview = await run("demo", "--limit", "2");
    assert.match(preview, /DEMO/);
    assert.match(preview, /1–2 of 18/);
    assert.equal(view.mode(), "off");
    assert.equal(existsSync(view.file), false);
  },
);

check(
  "history stops saving if an open database becomes readable by other users",
  async ({ post, dir, view }) => {
    await post(chat("first request"));
    assert.equal(view.list().length, 1);
    const file = join(dir, "history.sqlite");
    chmodSync(file, 0o644);
    try {
      assert.throws(() => view.list(), /private/);
      const response = await post(chat("should not be saved"));
      assert.equal(response.status, 200);
    } finally {
      chmodSync(file, 0o600);
    }
    assert.equal(view.list().length, 1);
    assert.equal(view.list({ search: "should not be saved" }).length, 0);
  },
  "full",
);

test("SQLite sidecars and history mode must be private, regular files", () =>
  isolated(async (dir) => {
    const history = new History(dir, { ...config.history, mode: "full" });
    const other = join(dir, "other");
    writeFileSync(other, "off", { mode: 0o600 });
    const preference = join(dir, "history.mode");
    symlinkSync(other, preference);
    assert.throws(() => history.mode(), /private/);
    assert.throws(() => history.setMode("full"), /private/);
    assert.equal(readFileSync(other, "utf8"), "off");
    writeFileSync(history.file, "", { mode: 0o600 });
    symlinkSync(other, history.file + "-wal");
    assert.throws(() => history.stats(), /private/);
    assert.equal(readFileSync(other, "utf8"), "off");
    history.close();
  }));

check(
  "a replay fails closed when the running bridge has a different provider mapping",
  async ({ post, view }) => {
    const response = await post(chat("private replay"), {
      "x-promptport-expected-provider": "claude",
    });
    assert.equal(response.status, 409);
    assert.equal(JSON.parse(response.text).error.code, "provider_changed");
    assert.equal(view.list().length, 0);
  },
  "full",
);
