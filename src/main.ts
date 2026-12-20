import { privateDirectory } from "./core/private-files.ts";
import { generator } from "./core/generate.ts";
import { service } from "./api/server.ts";
import { History } from "./history/store.ts";
import { settings, token } from "./core/config.ts";
import { providers } from "./providers/index.ts";
import { doctor } from "./doctor.ts";
import { background, command, control } from "./control.ts";

async function main() {
  if (process.platform === "win32")
    throw new Error("This build supports macOS and Linux process groups.");
  const config = settings(providers);
  const mode = process.argv[2];
  if (mode === "doctor") return doctor(config);
  if (mode === "status" || mode === "stop") {
    const status = await command(config.port, mode);
    console.log(`PromptPort ${status} on 127.0.0.1:${config.port}`);
    return;
  }
  if (mode === "up") return background();
  if (mode) throw new Error("Use npm start, npm stop, or npm run up, status or doctor.");
  const history = new History(privateDirectory(), config.history);
  const app = service(config, token(), generator(config, providers), history);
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
    (process.env.BRIDGE_TOKEN ? "BRIDGE_TOKEN" : ".local/bridge.key");
  if (process.send) process.send(info);
  else console.log(info);
}
main().catch((error) => {
  if (error?.code === "EADDRINUSE")
    console.error("Port occupied. Set BRIDGE_PORT or stop the other instance.");
  else if (error instanceof SyntaxError) console.error("Check configuration JSON syntax.");
  else console.error(error instanceof Error ? error.message : "Startup failed.");
  process.exitCode = 1;
});
