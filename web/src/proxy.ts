import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic route guard: bounce visitors without a session cookie to /login.
 * This is NOT the authorization boundary — every protected layout, route handler
 * and server action re-checks the session with `auth()` and scopes data by user id.
 */
const SESSION_COOKIES = ["authjs.session-token", "__Secure-authjs.session-token"];

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (!hasSession) {
    const url = new URL("/login", request.url);
    url.searchParams.set("callbackUrl", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/upload/:path*", "/songs/:path*", "/sheets/:path*", "/import/:path*", "/favorites/:path*", "/settings/:path*", "/profile/:path*"],
};
