// Management is available only over a socket inside the private project folder.
// A client with a bridge API token has no HTTP endpoint for stopping the server.
import { fork } from "node:child_process";
import { createServer, createConnection } from "node:net";
import { lstatSync, unlinkSync } from "node:fs";
import { privateDirectory } from "./core/config.ts";
import { once } from "node:events";

const pathFor = (port: number) => ".local/control-" + port + ".sock";

export async function control(port: number, stop: () => void) {
  privateDirectory();
  const path = pathFor(port);
  // The caller already holds the TCP port, so any old socket here is stale.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(1500, () => socket.destroy());
    socket.once("data", (chunk) => {
      const requested = chunk.toString() === "stop";
      socket.end(requested ? "stopping" : "running");
      if (requested) stop();
    });
  });
  server.listen(path);
  await once(server, "listening");
  return () => server.close();
}

export async function command(port: number, mode: "status" | "stop") {
  const socket = createConnection(pathFor(port));
  socket.setTimeout(2500, () => socket.destroy(new Error("Control request timed out.")));
  try {
    socket.write(mode);
    const [response] = await once(socket, "data");
    console.log("PromptPort " + response.toString() + " on 127.0.0.1:" + port);
  } catch {
    console.error("No bridge responded in this folder on port " + port + ".");
    process.exitCode = 1;
  } finally {
    socket.destroy();
  }
}

export async function background() {
  const child = fork(new URL("./main.ts", import.meta.url), [], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () => reject(new Error("Startup failed. Run npm start to see details.")));
    child.once("message", (message) => {
      child.disconnect();
      child.unref();
      console.log(message);
      resolve();
    });
  });
}
