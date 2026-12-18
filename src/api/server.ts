import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { BridgeError, safeError } from "../core/errors.ts";
import type { Generate, Settings } from "../core/types.ts";
import { startRecord } from "../history/record.ts";
import type { History } from "../history/store.ts";
import { decode, lookup } from "./request.ts";
import { sendJSON, output } from "./output.ts";

function authorize(req: IncomingMessage, key: Buffer) {
  const { host, origin, authorization } = req.headers;
  const port = req.socket.localPort;
  if (
    ![`127.0.0.1:${port}`, `localhost:${port}`].includes(host ?? "") ||
    origin !== undefined ||
    req.headers["forwarded"] !== undefined ||
    Object.keys(req.headers).some((k) => k.startsWith("x-forwarded-"))
  )
    throw new BridgeError(403, "local_only", "Only direct loopback clients are allowed.");
  const got = Buffer.from(authorization ?? "");
  if (got.length !== key.length || !timingSafeEqual(got, key))
    throw new BridgeError(
      401,
      "invalid_api_key",
      "Provide your local bridge token as a bearer credential.",
    );
}

async function readBody(req: IncomingMessage, limit: number) {
  const type = req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json" || (req.headers["content-encoding"] ?? "identity") !== "identity")
    throw new BridgeError(415, "unsupported_media_type", "Use uncompressed application/json.");
  const tooLarge = new BridgeError(
    413,
    "request_too_large",
    "Request exceeds the configured byte limit.",
  );
  if (Number(req.headers["content-length"]) > limit) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge;
    chunks.push(chunk);
  }
  try {
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    return JSON.parse(raw) as unknown;
  } catch {
    throw new BridgeError(400, "invalid_json", "Body must be valid UTF-8 JSON.");
  }
}

export function service(config: Settings, token: string, generate: Generate, history?: History) {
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
      authorize(req, key);
      const path = req.url?.split("?")[0] ?? "";
      const get = path === "/health" || path === "/v1/models" || path.startsWith("/v1/models/");
      if (!get && path !== "/v1/chat/completions" && path !== "/v1/responses")
        throw new BridgeError(
          404,
          "not_found",
          "Unknown endpoint. This service supports text generation only.",
        );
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
      const body = await readBody(req, config.maxRequestBytes);
      const request = decode(body, route, config);
      if (history)
        log = startRecord({
          history,
          route,
          request,
          target: lookup(config, request.model),
          storeFalse: (body as { store?: unknown }).store === false,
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
      sink = output(route, request, res, signal);
      const send = sink.delta;
      const result = await generate(
        request,
        signal,
        log
          ? async (text) => {
              await send(text);
              if (text) log?.sent();
            }
          : send,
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
      requestTimeout: 20000,
      headersTimeout: 10000,
      keepAliveTimeout: 5000,
      connectionsCheckingInterval: 2000,
    },
    (req, res) => {
      handle(req, res).catch(() => res.destroy());
    },
  );
  server.maxConnections = 64;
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
