import { proxyProblem, withApiSecurityHeaders } from "./security-headers";
/**
 * Same-origin `/api/*` forwarding (ARENA-000, review finding 1).
 *
 * This runs as a **route handler**, not a `next.config.ts` rewrite, on purpose. A rewrite is
 * materialised when routes are generated at *build* time, so `API_INTERNAL_URL` had to be known
 * then — but Compose only supplies it when the container *starts*. The image built fine and
 * forwarded nothing. The origin is therefore read per request, so the same image works in dev,
 * locally and on the server, and a missing value fails loudly (503) instead of silently 404ing.
 *
 * Everything is streamed through: method, query, body, and the cookie/CSRF headers in both
 * directions, because the session lives in first-party cookies (D27).
 */

/** Hop-by-hop headers that must not be forwarded (RFC 9110 §7.6.1), plus `host`. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
]);

/**
 * Just the variable this module reads. `Record<string, string | undefined>` so a test can pass
 * `{}` or a partial object without inventing a full `process.env`.
 */
export type ProxyEnv = Record<string, string | undefined>;

/** The API origin as configured *now* (trailing slashes removed), or null when unset. */
export function apiBase(env: ProxyEnv = process.env as ProxyEnv): string | null {
  const raw = env.API_INTERNAL_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

/** 503 problem+json: a web container without the API origin is misconfigured, not "not found". */
export function missingApiBase(): Response {
  return proxyProblem(503, {
    title: "API_INTERNAL_URL is not set",
    detail: "the web container cannot reach the api: set API_INTERNAL_URL",
  });
}

/**
 * Forwards one request to `<API_INTERNAL_URL>/api/<path>` and returns the upstream response.
 * `fetchImpl` is injectable so the behaviour can be tested without a network.
 */
export async function forwardRequest(
  request: Request,
  path: readonly string[],
  fetchImpl: typeof fetch = fetch,
  env: ProxyEnv = process.env as ProxyEnv,
): Promise<Response> {
  const base = apiBase(env);
  if (!base) return missingApiBase();
  // A malformed value is the same misconfiguration as a missing one, answered by the proxy.
  if (!URL.canParse(`${base}/api/`)) {
    return proxyProblem(503, {
      title: "API_INTERNAL_URL is not a valid URL",
      detail: "the web container cannot reach the api: fix API_INTERNAL_URL",
    });
  }
  try {
    return await forward(request, path, fetchImpl, base);
  } catch {
    // Anything else that throws on the way (unreachable upstream included) is a problem the proxy
    // writes, with the API's headers — never the framework's HTML 500.
    return proxyProblem(502, {
      title: "the api is unreachable",
      detail: "the web container could not reach the api",
    });
  }
}

async function forward(
  request: Request,
  path: readonly string[],
  fetchImpl: typeof fetch,
  base: string,
): Promise<Response> {
  const incoming = new URL(request.url);
  const target = new URL(`${base}/api/${path.join("/")}`);
  target.search = incoming.search;

  const headers = new Headers();
  for (const [name, value] of request.headers) {
    if (!HOP_BY_HOP.has(name.toLowerCase())) headers.set(name, value);
  }
  // Let the API build redirects and absolute URLs against the public origin, not the internal one.
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.replace(":", ""));

  const method = request.method.toUpperCase();

  // The shared report reads (contract 0.14.0-draft) take no session, and the API answers their
  // surface and address checks BEFORE reading the body: the body is streamed through untouched
  // (never buffered here), so a refused request is answered without waiting for it, and no cookie
  // or CSRF header is forwarded for them.
  const sharedRead = path[0] === "shared";
  if (sharedRead) {
    headers.delete("cookie");
    headers.delete("x-masaha-csrf");
  }
  // Unreachable upstream (refused, reset, DNS) throws here: forwardRequest answers 502.
  const upstream = await sendUpstream();
  async function sendUpstream(): Promise<Response> {
    return sharedRead
      ? fetchImpl(target, {
          method,
          headers,
          ...(request.body && method !== "GET" && method !== "HEAD"
            ? { body: request.body, duplex: "half" }
            : {}),
          redirect: "manual",
          cache: "no-store",
        } as RequestInit)
      : (async () => {
          const body =
            method === "GET" || method === "HEAD" ? undefined : await request.arrayBuffer();
          return fetchImpl(target, {
            method,
            headers,
            ...(body && body.byteLength > 0 ? { body } : {}),
            redirect: "manual",
            cache: "no-store",
          });
        })();
  }

  const responseHeaders = new Headers();
  for (const [name, value] of upstream.headers) {
    // `append` (not `set`) keeps every `set-cookie` header: there are two.
    if (!HOP_BY_HOP.has(name.toLowerCase())) responseHeaders.append(name, value);
  }
  // The API's own security headers come through too; set (not appended) so each has one value.
  withApiSecurityHeaders(responseHeaders);
  return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
}
