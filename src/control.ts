// Management is available only over a socket inside the private state directory.
// A client with a bridge API token has no HTTP endpoint for stopping the server.
import { fork } from "node:child_process";
import { createServer, createConnection } from "node:net";
import { lstatSync, unlinkSync } from "node:fs";
import { checkDirectory } from "./core/private-files.ts";
import { once } from "node:events";

// Keep the path relative. Deep project paths can exceed Unix socket path limits.
function pathFor(port: number, directory = process.env.PROMPTPORT_HOME || ".local") {
  checkDirectory(directory);
  return `${directory}/control-${port}.sock`;
}

export async function control(port: number, stop: () => void, directory?: string) {
  const path = pathFor(port, directory);
  // The caller already holds the TCP port, so any old socket here is stale.
  if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.setTimeout(1500, () => socket.destroy());
    socket.once("data", (chunk) => {
      const mode = chunk.toString();
      if (mode === "stop") {
        socket.end("stopping");
        stop();
      } else if (mode === "status") {
        socket.end("running");
      } else {
        socket.destroy();
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  return () => server.close();
}

export async function command(port: number, mode: "status" | "stop") {
  const expected = mode === "stop" ? "stopping" : "running";
  try {
    const path = pathFor(port);
    const stat = lstatSync(path);
    if (!stat.isSocket() || stat.uid !== process.getuid?.()) throw new Error();
    const socket = createConnection(path);
    socket.setTimeout(2500, () => socket.destroy(new Error("Control request timed out.")));
    try {
      socket.write(mode);
      let response = "";
      for await (const chunk of socket) {
        response += chunk;
        if (!expected.startsWith(response)) throw new Error();
      }
      if (response !== expected) throw new Error();
      return expected;
    } finally {
      socket.destroy();
    }
  } catch {
    throw new Error(`No bridge responded on port ${port}.`);
  }
}

export async function background() {
  const child = fork(process.argv[1]!, ["start"], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", () =>
      reject(new Error("Startup failed. Run the start command in the foreground to see details.")),
    );
    child.once("message", (message) => {
      child.disconnect();
      child.unref();
      console.log(message);
      resolve();
    });
  });
}
