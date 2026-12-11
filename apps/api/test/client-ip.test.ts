import type { Request } from "express";
import { describe, expect, it } from "vitest";
import { clientIp } from "../src/client-ip.js";

const fakeRequest = (headers: Record<string, string>, ip = "10.0.0.9") =>
  ({ ip, get: (name: string) => headers[name.toLowerCase()] }) as unknown as Request;

describe("clientIp", () => {
  it("uses the forwarded visitor address when the proxy secret matches", () => {
    const req = fakeRequest({ "x-proxy-secret": "test-proxy-secret-0123456789", "x-forwarded-for": "203.0.113.7" });
    expect(clientIp(req)).toBe("203.0.113.7");
  });

  it("ignores a forwarded address without the right secret", () => {
    expect(clientIp(fakeRequest({ "x-forwarded-for": "203.0.113.7" }))).toBe("10.0.0.9");
    expect(clientIp(fakeRequest({ "x-proxy-secret": "wrong", "x-forwarded-for": "203.0.113.7" }))).toBe("10.0.0.9");
  });
});
