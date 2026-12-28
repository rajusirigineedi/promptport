import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { BridgeError, providerError } from "./errors.ts";
import type { Launch, Provider, SendText, StreamSession } from "./types.ts";

const safePath = (process.env.PATH || "").split(delimiter).filter(isAbsolute).join(delimiter);
export function executable(provider: Pick<Provider, "id" | "binary">) {
  const override = process.env["BRIDGE_" + provider.id.toUpperCase() + "_BIN"];
  const candidates = override
    ? [override]
    : safePath
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => resolve(dir, provider.binary));
  for (const path of candidates) {
    if (!isAbsolute(path)) continue;
    try {
      accessSync(path, constants.X_OK);
      if (statSync(path).isFile()) return path;
    } catch {
      /* try the next absolute PATH entry */
    }
  }
  throw new BridgeError(
    503,
    "cli_unavailable",
    "Install " +
      provider.binary +
      " or set its absolute BRIDGE_" +
      provider.id.toUpperCase() +
      "_BIN path.",
  );
}

interface Runtime {
  provider: Provider;
  file: string;
  cwd: string;
  signal: AbortSignal;
}

function killGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {
    /* already gone */
  }
}

// Only pass environment needed to locate official clients and their own logins.
// Never inherit application keys, billing overrides or shell startup scripts.
function environment(cwd: string) {
  return {
    PATH: safePath,
    HOME: process.env.HOME,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    TMPDIR: cwd,
    LANG: "en_US.UTF-8",
    NO_COLOR: "1",
    TERM: "dumb",
    PWD: cwd,
  };
}

async function run(
  ctx: Runtime,
  launch: Launch | StreamSession,
  byteLimit: number,
  write: SendText,
) {
  const { provider, file, cwd, signal } = ctx;
  signal.throwIfAborted();
  const child = spawn(file, launch.args, {
    cwd,
    env: { ...environment(cwd), ...provider.environment?.(cwd) },
    detached: true,
    shell: false,
    stdio: "pipe",
  });
  const closed = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
  });
  let fault: BridgeError | undefined;
  let shutdown: NodeJS.Timeout | undefined;
  let diagnostics = "";
  let size = 0;
  const stop = () => {
    if (child.pid && !shutdown) {
      const pid = child.pid;
      killGroup(pid, "SIGTERM");
      shutdown = setTimeout(() => {
        killGroup(pid, "SIGKILL");
        child.stdout.destroy();
        child.stderr.destroy();
        child.stdin.destroy();
      }, 450);
    }
  };
  const account = (text: string) => {
    size += Buffer.byteLength(text);
    if (size > byteLimit) {
      fault = new BridgeError(
        502,
        "output_too_large",
        "The client exceeded the configured output limit.",
      );
      stop();
    }
  };
  child.on("error", () => {
    fault = new BridgeError(503, "cli_unavailable", "Could not launch " + provider.binary + ".");
    stop();
  });
  child.stdin.on("error", (error) => {
    if ((error as NodeJS.ErrnoException).code !== "EPIPE") {
      fault = providerError(provider.id, "");
      stop();
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("error", () => {
    fault = providerError(provider.id, "");
    stop();
  });
  child.stderr.on("data", (chunk: string) => {
    account(chunk);
    diagnostics = (diagnostics + chunk).slice(-16384);
  });
  child.stdout.setEncoding("utf8");
  signal.addEventListener("abort", stop, { once: true });
  try {
    if ("start" in launch) {
      launch.start({
        send(message) {
          signal.throwIfAborted();
          if (child.stdin.destroyed || child.stdin.writableEnded)
            throw providerError(provider.id, "");
          child.stdin.write(JSON.stringify(message) + "\n");
        },
        end() {
          child.stdin.end();
        },
      });
    } else {
      child.stdin.end(launch.input);
    }
    for await (const chunk of child.stdout as AsyncIterable<string>) {
      signal.throwIfAborted();
      account(chunk);
      if (fault) throw fault;
      await write(chunk);
    }
    const code = await closed;
    signal.throwIfAborted();
    if (fault) throw fault;
    if (code !== 0) throw providerError(provider.id, diagnostics);
    return diagnostics;
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) stop();
    await closed;
    signal.throwIfAborted();
    if (fault) throw fault;
    if (error instanceof BridgeError) throw error;
    throw providerError(provider.id, diagnostics);
  } finally {
    signal.removeEventListener("abort", stop);
    if (shutdown) {
      clearTimeout(shutdown);
      if (child.pid) killGroup(child.pid, "SIGKILL");
    }
  }
}

export function probe(ctx: Runtime) {
  return async (args: string[]) => {
    let text = "";
    const stderr = await run(ctx, { args, input: "" }, 65536, async (chunk) => {
      text += chunk;
    });
    return text || stderr;
  };
}

export async function runProvider(
  ctx: Runtime,
  launch: Launch | StreamSession,
  limit: number,
  accept: (event: unknown) => Promise<void>,
) {
  const wire = "start" in launch ? "jsonl" : (ctx.provider.wire ?? "jsonl");
  let tail = "";
  const line = async (raw: string) => {
    if (!raw.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      const error = providerError(ctx.provider.id, raw);
      if (error.code !== "provider_error") throw error;
      throw new BridgeError(502, "invalid_cli_output", "Expected valid JSON from the CLI.");
    }
    await accept(value);
  };
  await run(ctx, launch, limit, async (chunk) => {
    if (wire !== "jsonl") {
      tail += chunk;
      return;
    }
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    for (const item of lines) await line(item);
  });
  if (wire === "text") await accept(tail);
  else if (tail) await line(tail);
}
