import test from "node:test";
import assert from "node:assert/strict";
import { example } from "../examples/new-provider.ts";
import { isolated } from "../src/core/generate.ts";
import { runProvider } from "../src/core/process.ts";

for (const wire of ["json", "text"] as const) {
  test("new adapters can consume buffered " + wire + " without HTTP changes", async () => {
    const value = wire === "json" ? { message: "line one\nline two" } : "line one\nline two";
    const input = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    const provider = { ...example, wire };
    const received: unknown[] = [];
    await isolated(async (cwd) => {
      const ctx = { cwd, provider, signal: AbortSignal.timeout(4000), file: process.execPath };
      await runProvider(
        ctx,
        { input, args: ["-e", "process.stdin.pipe(process.stdout)"] },
        4096,
        async (event) => {
          received.push(event);
        },
      );
    });
    assert.deepEqual(received, [value]);
    if (wire === "text") {
      const decoder = provider.decoder();
      assert.equal(decoder.push(received[0]), input);
      assert.equal(decoder.finish().finish, "stop");
    }
  });
}
