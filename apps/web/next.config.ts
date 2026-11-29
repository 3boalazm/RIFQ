import path from "node:path";
import type { NextConfig } from "next";
import {
  API_PROXY_SECURITY_HEADERS,
  WEB_STATIC_SECURITY_HEADERS,
} from "./src/lib/security-headers";

/**
 * The review build talks to the API through a same-origin path (`/api/*`) so the session cookie
 * and CSRF token stay first-party (D27).
 *
 * The forwarding itself is NOT a rewrite here: a rewrite is baked in when the image is built, but
 * `API_INTERNAL_URL` is only known when the container starts (review finding 1). It lives in
 * `src/app/api/[...path]/route.ts`, which reads the variable per request.
 */
const nextConfig: NextConfig = {
  output: "standalone",
  // The AT-01 run needs its own build (mock API mode is inlined at build time, see `e2e-server.mjs`),
  // so it builds into a separate directory instead of overwriting the real `.next`.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // Monorepo: trace from the repository root so the standalone bundle carries shared packages.
  outputFileTracingRoot: path.join(__dirname, "../../"),
  poweredByHeader: false,
  reactStrictMode: true,
  async headers() {
    return [
      {
        // Pages and assets; /api/* answers get the API's set from the proxy (lib/api-proxy.ts).
        source: "/:path((?!api/).*)",
        // The CSP itself is per request (src/middleware.ts: it carries a nonce).
        headers: [...WEB_STATIC_SECURITY_HEADERS],
      },
      {
        // Every /api/* answer, including the ones the framework writes before the route handler
        // runs (an unsupported method's 405): the API's policy. The proxy sets the same values on
        // what it returns (lib/api-proxy.ts), so a response never carries two different policies.
        source: "/api/:path*",
        headers: Object.entries(API_PROXY_SECURITY_HEADERS).map(([key, value]) => ({ key, value })),
      },
    ];
  },
};

export default nextConfig;
