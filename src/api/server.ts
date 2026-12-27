import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { BridgeError, safeError, bad } from "../core/errors.ts";
import type { Generate, Settings } from "../core/types.ts";
import { startRecord } from "../history/record.ts";
import type { History } from "../history/store.ts";
import type { Session } from "../share/session.ts";
import { authorize, readBody } from "./http.ts";
import { decode, lookup } from "./request.ts";
import { sendJSON, output } from "./output.ts";

type Access = { history?: History; session?: never } | { session: Session; history?: never };

export function service(
  config: Settings,
  token: string,
  generate: Generate,
  { history, session }: Access = {},
) {
  const key = Buffer.from("Bearer " + token);
  const started = Math.floor(Date.now() / 1000);
  const pending = new Set<AbortController>();
  const model = (id: string) => ({
    id,
    object: "model",
    created: started,
    owned_by: lookup(config, id).provider,
  });

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const clock = performance.now();
    const startedAt = Date.now();
    const ctrl = new AbortController();
    const { signal } = ctrl;
    pending.add(ctrl);
    let sink: ReturnType<typeof output> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let log: ReturnType<typeof startRecord>;
    const requestId = "req_" + randomUUID().replaceAll("-", "");
    res.setHeader("x-request-id", requestId);
    res.setHeader("cache-control", "no-store");
    res.setHeader("x-content-type-options", "nosniff");
    const disconnected = () =>
      ctrl.abort(new BridgeError(499, "client_closed", "Client disconnected."));
    res.on("close", disconnected);
    res.on("error", disconnected);
    try {
      authorize(req, key, session);
      const path = req.url?.split("?")[0] ?? "";
      const get =
        path === "/v1/models" ||
        (!session && (path === "/health" || path.startsWith("/v1/models/")));
      if (!get && path !== "/v1/chat/completions" && (session || path !== "/v1/responses"))
        throw new BridgeError(404, "not_found", "Unknown endpoint.");
      if (req.method !== (get ? "GET" : "POST")) {
        res.setHeader("allow", get ? "GET" : "POST");
        throw new BridgeError(405, "method_not_allowed", "Incorrect HTTP method.");
      }
      if (get) {
        req.resume();
        if (path === "/health") return sendJSON(res, 200, { status: "ok" });
        if (path === "/v1/models")
          return sendJSON(res, 200, { object: "list", data: [...config.models.keys()].map(model) });
        let name;
        try {
          name = decodeURIComponent(path.slice("/v1/models/".length));
        } catch {
          throw new BridgeError(400, "bad_path", "Invalid model path.");
        }
        return sendJSON(res, 200, model(name));
      }
      const route = path === "/v1/responses" ? "responses" : "chat";
      const request = decode(await readBody(req, config.maxRequestBytes), route, config, !!session);
      if (request.messages.some((m) => m.content.includes(token)))
        bad(route === "chat" ? "messages" : "input", "Remove the API credential from the prompt.");

      const expected = req.headers["x-promptport-expected-provider"];
      if (expected !== undefined && expected !== request.target.provider)
        throw new BridgeError(
          409,
          "provider_changed",
          "The active model points to a different provider.",
        );

      session?.reserve();
      if (history)
        log = startRecord({
          history,
          route,
          request,
          headers: req.headers,
          key: token,
          requestId,
          started: startedAt,
          clock,
        });
      signal.throwIfAborted();
      timer = setTimeout(
        () =>
          ctrl.abort(new BridgeError(504, "provider_timeout", "Queue or CLI deadline exceeded.")),
        config.timeoutMs,
      );
      sink = output(route, request, res, signal, log?.sent);
      const result = await generate(
        request.functions ? { ...request, stream: false } : request,
        signal,
        sink.delta,
        log?.onStart,
      );
      await sink.finish(result);
      log?.finish(result);
    } catch (cause) {
      const error = safeError(signal.aborted ? signal.reason : cause);
      log?.finish(undefined, error, res.headersSent ? res.statusCode : undefined);
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) {
        sink?.fail(error);
        return;
      }
      if (!req.complete) {
        res.setHeader("connection", "close");
        req.resume();
      }
      if (error.status === 401) res.setHeader("www-authenticate", "Bearer");
      res.setHeader("x-should-retry", "false");
      sendJSON(res, error.status, { error: error.payload() });
    } finally {
      clearTimeout(timer);
      pending.delete(ctrl);
    }
  }
  const server = createServer(
    {
      maxHeaderSize: 16384,
      requestTimeout: 20000,
      headersTimeout: 10000,
      keepAliveTimeout: 5000,
      connectionsCheckingInterval: 2000,
    },
    (req, res) => {
      handle(req, res).catch(() => res.destroy());
    },
  );
  // Enforce the byte cap above without silently discarding later headers.
  server.maxHeadersCount = 0;
  server.maxConnections = session ? 12 : 64;
  server.maxRequestsPerSocket = 500;
  return {
    listen(): Promise<number> {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, "127.0.0.1", () => {
          server.off("error", reject);
          resolve((server.address() as AddressInfo).port);
        });
      });
    },
    close(): Promise<void> {
      return new Promise((resolve) => {
        server.close(() => resolve());
        for (const active of pending)
          active.abort(new BridgeError(503, "shutdown", "Bridge shutting down."));
        server.closeAllConnections();
      });
    },
  };
}
