/**
 * The web's security policy (ARENA-012b). One source for the middleware (per-request CSP with a
 * fresh nonce) and next.config (the static headers), so the tests check what is served.
 *
 * Scripts run only with this request's nonce ('strict-dynamic' lets Next.js load its own chunks from
 * them); no inline style attribute is allowed; the page talks only to its own origin (the API is the
 * same-origin /api proxy, D27); it may not be framed. HSTS is set by the TLS proxy, not here.
 */
export function contentSecurityPolicy(nonce: string, dev = false): string {
  return [
    "default-src 'self'",
    // Development only: React's dev tooling needs eval. The production build never gets it.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    `style-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-inline'" : ""}`,
    "style-src-attr 'none'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "media-src 'none'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const WEB_STATIC_SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value:
      "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()",
  },
];

/**
 * What every /api/* answer carries, whether the API produced it (forwarded) or the web proxy did
 * (the mock build's 503, a missing API_INTERNAL_URL, an unreachable upstream). The same values the
 * API sets itself (apps/api/src/common/security-headers.ts); the proxy sets them on every answer,
 * so the public /api path never depends on which side wrote the response.
 */
export const API_PROXY_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "content-security-policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "permissions-policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()",
};

export function withApiSecurityHeaders(headers: Headers): Headers {
  for (const [name, value] of Object.entries(API_PROXY_SECURITY_HEADERS)) headers.set(name, value);
  return headers;
}

/** A problem+json answer written by the web proxy itself, with the API's security headers. */
export function proxyProblem(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ type: "about:blank", status, ...body }), {
    status,
    headers: withApiSecurityHeaders(
      new Headers({ "content-type": "application/problem+json", "cache-control": "no-store" }),
    ),
  });
}
