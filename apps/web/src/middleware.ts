import { NextResponse, type NextRequest } from "next/server";

// A cheap first check so a signed-out visitor goes straight to the login page.
// The API still decides whether the session is valid; an expired cookie is
// caught by the app's first request and sent here too.
export function middleware(req: NextRequest) {
  const signedIn = req.cookies.has("sid");
  const onLogin = req.nextUrl.pathname === "/login";
  if (!signedIn && !onLogin) return NextResponse.redirect(new URL("/login", req.url));
  return NextResponse.next();
}

export const config = { matcher: ["/", "/login"] };
