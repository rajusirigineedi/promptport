import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { executable } from "../core/process.ts";

export function httpsHost(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error("Expected an HTTPS origin, e.g. https://dev.example.com");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.hash ||
    !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,63}$/.test(url.hostname) ||
    url.hostname.endsWith(".localhost")
  )
    throw new Error("Use the public HTTPS hostname alone, without credentials, port or path.");
  return url.host;
}

// Only accept the HTTPS endpoint announced by the child we started. Agent
// diagnostics can contain account information. Surface error codes alone.
export function startNgrok(port: number, controller: AbortController): Promise<string> {
  const file = executable({ id: "ngrok", binary: "ngrok" });
  const { signal } = controller;
  signal.throwIfAborted();
  const child = spawn(
    file,
    [
      "http",
      "http://127.0.0.1:" + port,
      "--inspect=false",
      "--log=stdout",
      "--log-format=json",
      "--log-level=info",
    ],
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        USER: process.env.USER,
        XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
        NGROK_AUTHTOKEN: process.env.NGROK_AUTHTOKEN,
      },
    },
  );
  let failure: string | undefined;
  let kill: NodeJS.Timeout | undefined;
  const stop = (reason: string) => controller.abort(new Error(reason));
  child.once("error", () => stop("Could not launch ngrok. Check your installation."));
  child.once("close", () => {
    clearTimeout(kill);
    stop(failure ?? "ngrok stopped. Check the agent and your sign-in.");
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => stop("Timed out waiting for ngrok."), 24_000);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          kill = setTimeout(() => child.kill("SIGKILL"), 1000);
          kill.unref();
        }
        reject(signal.reason);
      },
      { once: true },
    );
    for (const input of [child.stdout, child.stderr]) {
      createInterface({ input }).on("line", (line) => {
        failure = line.match(/ERR_NGROK_\d+/)?.[0] ?? failure;
        let item;
        try {
          item = JSON.parse(line);
        } catch {
          return;
        }
        if (
          item?.msg !== "started tunnel" ||
          typeof item.url !== "string" ||
          !item.url.startsWith("https://")
        )
          return;
        try {
          const host = httpsHost(item.url);
          if (!/^[a-z0-9-]+\.ngrok(?:-free)?\.(?:app|dev|io|com)$/.test(host)) throw new Error();
          clearTimeout(timer);
          resolve(host);
        } catch {
          stop("Unexpected ngrok hostname. For custom domains use --external.");
        }
      });
    }
  });
}

// Check routing without sending credentials to an unverified public endpoint.
export async function checkTunnel(host: string, signal: AbortSignal) {
  const res = await fetch("https://" + host + "/v1/models", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    redirect: "error",
    headers: { accept: "application/json", "user-agent": "PromptPort-Check/1.0" },
  });
  if (
    res.status !== 401 ||
    !res.headers.get("x-request-id") ||
    !res.headers.get("content-type")?.includes("application/json")
  ) {
    await res.body?.cancel();
    throw new Error("ngrok didn't return the expected authentication challenge. Check the tunnel.");
  }
  await res.body?.cancel();
}
