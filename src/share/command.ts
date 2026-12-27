import { parseArgs } from "node:util";
import { service } from "../api/server.ts";
import { generator } from "../core/generate.ts";
import type { Settings } from "../core/types.ts";
import { providers } from "../providers/index.ts";
import { checkTunnel, httpsHost, startNgrok } from "./ngrok.ts";
import { Session, requestLimit, restricted } from "./session.ts";
import { setupPage } from "./setup.ts";

const usage = `promptport share [--model ALIAS] [--external https://dev.example.com] [--port PORT]

Run a temporary Chat Completions endpoint for your hosted backend.
The default starts your installed ngrok agent and shares only claude.
For a tunnel you manage, use --external and forward it to 127.0.0.1:8788.
Preserve the public Host header and send X-Forwarded-Proto: https.
Each session lasts up to 30 minutes and allows 12 generation requests.
Press Ctrl+C to end the session and invalidate its key.`;

export async function share(config: Settings, args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      model: { type: "string" },
      external: { type: "string" },
      port: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  const model = values.model ?? "claude";
  const external = values.external === undefined ? undefined : httpsHost(values.external);
  const port = values.port === undefined ? (external ? 8788 : 0) : Number(values.port);
  if (values.port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    throw new Error("Use a share port between 1 and 65535.");
  if (port === config.port)
    throw new Error("Choose a different port for sharing. Keep the local port private.");
  const settings = restricted(config, model, port);
  const session = new Session();
  const app = service(settings, session.key, generator(settings, providers), { session });
  const controller = new AbortController();
  const { signal } = controller;
  const stop = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const name of signals) process.once(name, stop);
  const timer = setTimeout(stop, session.expires - Date.now());
  try {
    const bound = await app.listen();
    session.host = external ?? (await startNgrok(bound, controller));
    if (external) console.log("Forward your tunnel to http://127.0.0.1:" + bound);
    else await checkTunnel(session.host, signal);
    const page = await setupPage(session, signal);
    signal.throwIfAborted();
    console.log("Base URL: https://" + session.host + "/v1");
    console.log(
      "Model:",
      model,
      "·",
      requestLimit,
      "requests · expires",
      new Date(session.expires).toLocaleTimeString(),
    );
    console.log("Temporary key (open locally once within 5 minutes):", page);
    console.log("Press Ctrl+C to stop sharing.");
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    if (signal.reason?.name !== "AbortError") throw signal.reason;
  } catch (error) {
    if (!signal.aborted || signal.reason?.name !== "AbortError") throw error;
  } finally {
    session.host = "";
    stop();
    clearTimeout(timer);
    for (const name of signals) process.off(name, stop);
    await app.close();
  }
}
