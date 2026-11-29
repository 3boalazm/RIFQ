import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "@/lib/security-headers";

/**
 * A fresh CSP nonce per page request (ARENA-012b). Next.js reads the policy from the request
 * headers and puts the nonce on the scripts it renders; the same policy goes on the response.
 * The /api proxy is excluded: the API sets its own (stricter) headers on what it returns.
 */
export function middleware(request: NextRequest) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const nonce = btoa(String.fromCharCode(...bytes));
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development");
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  return response;
}

export const config = {
  matcher: [
    // Every document request, prefetches included (a prefetch header must never yield a page
    // without a policy). /api answers carry the API's own policy (lib/api-proxy.ts).
    "/((?!api/|_next/static|_next/image|favicon.ico|mockServiceWorker.js).*)",
  ],
};
