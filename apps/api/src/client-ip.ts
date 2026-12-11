import { timingSafeEqual } from "node:crypto";
import type { Request } from "express";
import { config } from "./config.js";

/**
 * The visitor's address, for rate limiting.
 *
 * Locally the web proxy is the only hop, so Express's `req.ip` is already the
 * visitor. Hosted, a load balancer sits in front of the API and `req.ip` would
 * be the web app's server for every user. The proxy then proves itself with
 * PROXY_SECRET and passes the visitor's address in X-Forwarded-For. A caller
 * without the secret can't spoof it: they get their own connecting address.
 */
export function clientIp(req: Request): string {
  const secret = config.PROXY_SECRET;
  const sent = req.get("x-proxy-secret");
  if (secret && sent && sameString(sent, secret)) {
    const forwarded = req.get("x-forwarded-for")?.split(",")[0]?.trim();
    if (forwarded) return forwarded;
  }
  return req.ip ?? "unknown";
}

function sameString(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
