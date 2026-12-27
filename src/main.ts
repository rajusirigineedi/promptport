import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { service } from "./api/server.ts";
import { settings, token } from "./core/config.ts";
import { generator } from "./core/generate.ts";
import { privateDirectory } from "./core/private-files.ts";
import { doctor } from "./doctor.ts";
import { clean } from "./history/view.ts";
import { providers } from "./providers/index.ts";
import { share } from "./share/command.ts";
import { background, command, control } from "./control.ts";

const help = `PromptPort · local AI for your development backend

  promptport start             Run on 127.0.0.1:8787 in the foreground
  promptport up                Start the local server in the background
  promptport status            Check the local server
  promptport stop              Stop the local server
  promptport token             Print the local key, e.g. promptport token | pbcopy
  promptport doctor            Check provider installations and sign-ins
  promptport history [action]  Browse history or run history --help
  promptport share             Start a temporary ngrok endpoint for claude
  promptport share --help      Choose a model or use your own HTTPS tunnel

Set BRIDGE_PORT to change the local port. Sharing runs independently.`;

async function main() {
  if (process.platform === "win32")
    throw new Error("This build supports macOS and Linux process groups.");
  const [mode, ...args] = process.argv.slice(2);
  if (!mode || ["help", "--help", "-h"].includes(mode)) return console.log(help);
  if (mode === "--version" || mode === "-v") {
    const pkg = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    return console.log(JSON.parse(pkg).version);
  }
  // Unix socket names are short on macOS. A relative name inside the state
  // directory works even if the installation or the checkout is deeply nested.
  if (process.env.PROMPTPORT_HOME && ["start", "status", "stop", "history"].includes(mode)) {
    process.env.BRIDGE_CONFIG = resolve(process.env.BRIDGE_CONFIG || "bridge.json");
    process.chdir(privateDirectory());
    process.env.PROMPTPORT_HOME = ".";
  }
  if (mode === "history") {
    const { historyCommand } = await import("./history/cli.ts");
    return historyCommand(args);
  }
  if (mode === "share") return share(settings(providers), args);
  if (args.length) throw new Error("Unexpected arguments. Run promptport --help.");
  if (mode === "token") {
    process.stdout.write(token({ create: false }) + (process.stdout.isTTY ? "\n" : ""));
    return;
  }
  const config = settings(providers);
  if (mode === "doctor") return doctor(config);
  if (mode === "status" || mode === "stop") {
    const status = await command(config.port, mode);
    console.log(`PromptPort ${status} on 127.0.0.1:${config.port}`);
    return;
  }
  if (mode === "up") return background();
  if (mode !== "start") throw new Error("Unknown command. Run promptport --help.");
  const { History } = await import("./history/store.ts");
  const home = privateDirectory();
  const history = new History(home, config.history);
  const app = service(config, token(), generator(config, providers), { history });
  const port = await app.listen();
  process.once("exit", () => history.close());
  let closeControl: () => void;
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    closeControl();
    void app.close();
  }
  try {
    closeControl = await control(port, stop);
  } catch (error) {
    await app.close();
    throw error;
  }
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const info =
    "PromptPort listening on http://127.0.0.1:" +
    port +
    "/v1\nModels: " +
    [...config.models.keys()].join(", ") +
    ". Local token: " +
    (process.env.BRIDGE_TOKEN ? "BRIDGE_TOKEN" : join(home, "bridge.key"));
  if (process.send) process.send(info);
  else console.log(info);
}
main().catch((error) => {
  if (error?.code === "EADDRINUSE")
    console.error("Port occupied. Set BRIDGE_PORT or stop the other instance.");
  else if (error instanceof SyntaxError) console.error("Check configuration JSON syntax.");
  else console.error(clean(error instanceof Error ? error.message : "Startup failed."));
  process.exitCode = 1;
});
