import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Session } from "./session.ts";

// The key never goes into shell history, the terminal log or a file. The
// single-use reveal page has its own loopback listener, outside the tunnel.
export async function setupPage(session: Session, signal: AbortSignal) {
  signal.throwIfAborted();
  const path = "/setup/" + randomBytes(24).toString("base64url");
  const expires = Math.min(session.expires, Date.now() + 5 * 60_000);
  let used = false;
  const page = createServer(
    { maxHeaderSize: 8192, requestTimeout: 8000, headersTimeout: 5000 },
    (req, res) => {
      const h = req.headers;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      res.setHeader("Referrer-Policy", "no-referrer");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Connection", "close");
      if (
        used ||
        signal.aborted ||
        Date.now() >= expires ||
        req.url !== path ||
        h.host !== "127.0.0.1:" + req.socket.localPort ||
        req.headersDistinct.host?.length !== 1 ||
        req.method !== "GET" ||
        h.origin !== undefined ||
        (h["sec-fetch-site"] !== undefined && h["sec-fetch-site"] !== "none") ||
        Object.keys(h).some((n) => n === "forwarded" || n === "via" || n.startsWith("x-forwarded"))
      ) {
        res.writeHead(404).end();
        return;
      }
      used = true;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(
        '<!doctype html><meta charset="utf-8"><title>PromptPort</title><h1>PromptPort</h1>' +
          "<details><summary>Reveal temporary API key</summary><p><code>" +
          session.key +
          "</code></p></details><p>Copy this key into your backend, then close this tab. The key stops working when the share ends.</p>",
      );
      page.close();
    },
  );
  page.listen(0, "127.0.0.1");
  await once(page, "listening");
  function close() {
    if (page.listening) page.close();
    page.closeAllConnections();
  }
  const timer = setTimeout(close, Math.max(1, expires - Date.now()));
  page.once("close", () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", close);
  });
  signal.addEventListener("abort", close, { once: true });
  if (signal.aborted) {
    close();
    signal.throwIfAborted();
  }
  return "http://127.0.0.1:" + (page.address() as AddressInfo).port + path;
}
