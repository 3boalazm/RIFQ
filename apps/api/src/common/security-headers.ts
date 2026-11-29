import type { NextFunction, Request, Response } from "express";

/**
 * Response headers on EVERY API answer (ARENA-012b), set before anything else runs so the readiness
 * 503s, the shared-report answers and every problem carry them too. The API serves JSON and one PDF,
 * never a page: nothing it returns may run script, be framed or be embedded by another origin.
 * HSTS is the proxy's (NPM terminates TLS, docs/operations/code-and-canvas-hosting.md).
 */
export const API_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy":
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=(), browsing-topics=()",
};

export function securityHeaders() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) res.setHeader(name, value);
    next();
  };
}
