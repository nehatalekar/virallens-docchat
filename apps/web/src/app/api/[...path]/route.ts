import type { NextRequest } from "next/server";

// Same-origin proxy to the Express API. Keeping the browser on one origin means
// the session cookie is first-party (SameSite=Lax) and we need no CORS at all.
// Read at request time so one built image works against any API_URL.

export const dynamic = "force-dynamic";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

async function proxy(req: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const apiUrl = process.env.API_URL ?? "http://localhost:4000";
  const { path } = await params;
  const target = new URL(`/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`, apiUrl);

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key)) headers.set(key, value);
  });
  const clientIp = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (clientIp) headers.set("x-forwarded-for", clientIp);
  // Proves to the API that this request came through us, so it can trust the
  // visitor address above (see apps/api/src/client-ip.ts). Never pass on a
  // value the browser sent.
  headers.delete("x-proxy-secret");
  if (process.env.PROXY_SECRET) headers.set("x-proxy-secret", process.env.PROXY_SECRET);

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const upstream = await fetch(target, {
    method: req.method,
    headers,
    body: hasBody ? req.body : undefined,
    // Required by Node's fetch when streaming a request body (file uploads).
    ...(hasBody ? { duplex: "half" } : {}),
    redirect: "manual",
    cache: "no-store",
  } as RequestInit);

  const resHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key) && key !== "set-cookie") resHeaders.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) resHeaders.append("set-cookie", cookie);

  // Pass the body through as a stream so chat answers arrive token by token.
  return new Response(upstream.body, { status: upstream.status, headers: resHeaders });
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
