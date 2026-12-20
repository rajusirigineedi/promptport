import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { BridgeError } from "../core/errors.ts";

// Node merges or ignores duplicate headers in req.headers. Require one
// interpretation of the destination, credentials and body encoding.
const singleHeaders = ["host", "authorization", "content-type", "content-encoding"];

export function authorize(req: IncomingMessage, key: Buffer) {
  const fields = req.headersDistinct;
  if (singleHeaders.some((name) => (fields[name]?.length ?? 0) > 1))
    throw new BridgeError(400, "duplicate_header", "Repeated request header.");

  const { host, origin, authorization, forwarded, via } = req.headers;
  const port = req.socket.localPort;
  if (
    (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) ||
    origin !== undefined ||
    forwarded !== undefined ||
    via !== undefined ||
    Object.keys(fields).some((name) => name === "x-forwarded" || name.startsWith("x-forwarded-"))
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

export async function readBody(req: IncomingMessage, limit: number) {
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
