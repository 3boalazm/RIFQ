import { afterEach, describe, expect, it, vi } from "vitest";
import { apiBase, forwardRequest, type ProxyEnv } from "./api-proxy";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { API_PROXY_SECURITY_HEADERS } from "./security-headers";

/**
 * The `/api/*` forwarding must work with `API_INTERNAL_URL` known only at **runtime** (review
 * finding 1). Every test sets the variable *after* the module was imported, which is exactly the
 * situation the build-time rewrite could not handle.
 */
function request(path: string, init: RequestInit = {}) {
  return new Request(`http://localhost:3000/api/${path}`, init);
}

function fakeFetch(response: Response, seen: { url?: string; init?: RequestInit } = {}) {
  return (async (url: URL | string, init: RequestInit) => {
    seen.url = String(url);
    seen.init = init;
    return response;
  }) as unknown as typeof fetch;
}

const ENV = (value?: string): ProxyEnv => (value === undefined ? {} : { API_INTERNAL_URL: value });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("apiBase", () => {
  it("reads the variable per call, not at import time", () => {
    expect(apiBase(ENV("http://api-a:3001"))).toBe("http://api-a:3001");
    expect(apiBase(ENV("http://api-b:3001///"))).toBe("http://api-b:3001");
    expect(apiBase(ENV(""))).toBeNull();
    expect(apiBase({})).toBeNull();
  });
});

describe("runtime /api forwarding", () => {
  it("targets whatever origin is configured at request time", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (url: URL | string) => {
      seen.push(String(url));
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as unknown as typeof fetch;

    const first = await forwardRequest(
      request("health/live"),
      ["health", "live"],
      fetchImpl,
      ENV("http://api-a:3001"),
    );
    expect(first.status).toBe(200);
    await forwardRequest(
      request("health/live"),
      ["health", "live"],
      fetchImpl,
      ENV("http://api-b:3001/"),
    );

    expect(seen).toEqual([
      "http://api-a:3001/api/health/live",
      "http://api-b:3001/api/health/live",
    ]);
  });

  it("answers 503 problem+json when the variable is missing", async () => {
    const response = await forwardRequest(request("health/live"), ["health", "live"], fetch, ENV());
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(await response.json()).toMatchObject({
      title: expect.stringContaining("API_INTERNAL_URL"),
    });
  });

  it("forwards method, body, query and the session cookies", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const req = new Request("http://localhost:3000/api/review/comments?itemKey=rule:R01", {
      method: "POST",
      headers: { cookie: "masaha_session=abc; masaha_csrf=def", "x-masaha-csrf": "def" },
      body: JSON.stringify({ body: "x" }),
    });
    await forwardRequest(
      req,
      ["review", "comments"],
      fakeFetch(new Response(null, { status: 204 }), seen),
      ENV("http://api:3001"),
    );

    expect(seen.url).toBe("http://api:3001/api/review/comments?itemKey=rule:R01");
    expect(seen.init?.method).toBe("POST");
    const headers = seen.init?.headers as Headers;
    expect(headers.get("cookie")).toBe("masaha_session=abc; masaha_csrf=def");
    expect(headers.get("x-masaha-csrf")).toBe("def");
    expect(headers.get("x-forwarded-host")).toBe("localhost:3000");
    expect(await new Response(seen.init?.body as ArrayBuffer).text()).toBe('{"body":"x"}');
  });

  it("sends no body for GET and HEAD", async () => {
    for (const method of ["GET", "HEAD"]) {
      const seen: { init?: RequestInit } = {};
      await forwardRequest(
        request("me", { method }),
        ["me"],
        fakeFetch(new Response(null, { status: 200 }), seen),
        ENV("http://api:3001"),
      );
      expect(seen.init?.body).toBeUndefined();
    }
  });

  it("passes upstream set-cookie headers through unchanged", async () => {
    const headers = new Headers();
    headers.append("set-cookie", "masaha_session=abc; Path=/; HttpOnly");
    headers.append("set-cookie", "masaha_csrf=def; Path=/");
    const response = await forwardRequest(
      request("auth/login"),
      ["auth", "login"],
      fakeFetch(new Response(null, { status: 200, headers })),
      ENV("http://api:3001"),
    );
    expect(response.headers.getSetCookie()).toEqual([
      "masaha_session=abc; Path=/; HttpOnly",
      "masaha_csrf=def; Path=/",
    ]);
  });

  it("keeps the upstream Cache-Control: no-store on participant responses (D36)", async () => {
    const response = await forwardRequest(
      request("assessment/result"),
      ["assessment", "result"],
      fakeFetch(
        new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json", "cache-control": "no-store" },
        }),
      ),
      ENV("http://api:3001"),
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("drops hop-by-hop headers instead of forwarding them", async () => {
    const seen: { init?: RequestInit } = {};
    const req = new Request("http://localhost:3000/api/me", {
      headers: { connection: "keep-alive", te: "trailers", "x-real-ip": "10.0.0.1" },
    });
    await forwardRequest(
      req,
      ["me"],
      fakeFetch(new Response(null, { status: 200 }), seen),
      ENV("http://api:3001"),
    );
    const headers = seen.init?.headers as Headers;
    expect(headers.get("connection")).toBeNull();
    expect(headers.get("te")).toBeNull();
    expect(headers.get("x-real-ip")).toBe("10.0.0.1");
  });

  it("preserves the upstream status, including errors", async () => {
    const response = await forwardRequest(
      request("me"),
      ["me"],
      fakeFetch(new Response(null, { status: 401 })),
      ENV("http://api:3001"),
    );
    expect(response.status).toBe(401);
  });
});

describe("shared report reads are streamed, never buffered (ARENA-011, GPT on #47)", () => {
  it("passes the body as a stream and drops the session cookie and CSRF header", async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const res = await forwardRequest(
      request("shared/report", {
        method: "POST",
        headers: {
          cookie: "masaha_session=x",
          "x-masaha-csrf": "y",
          "content-type": "application/json",
        },
        body: '{"token":"t"}',
      }),
      ["shared", "report"],
      fakeFetch(new Response(null, { status: 404 }), seen),
      ENV("http://api:3001"),
    );
    expect(res.status).toBe(404);
    expect(seen.init?.body).toBeInstanceOf(ReadableStream);
    expect((seen.init as { duplex?: string }).duplex).toBe("half");
    const headers = new Headers(seen.init?.headers);
    expect(headers.get("cookie")).toBeNull();
    expect(headers.get("x-masaha-csrf")).toBeNull();
  });

  it("returns an upstream refusal while the request body is still open (real sockets)", async () => {
    const { createServer } = await import("node:http");
    // A stand-in API that answers 429 as soon as the headers arrive, without reading the body.
    const api = createServer((_req, res) => {
      res.writeHead(429, { "content-type": "application/problem+json", "retry-after": "60" });
      res.end('{"status":429,"code":"RATE_LIMITED"}');
    });
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    const port = (api.address() as { port: number }).port;
    let close: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"token":"'));
        close = () => controller.close(); // never called before the answer arrives
      },
    });
    try {
      const incoming = new Request("http://localhost:3000/api/shared/report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit);
      const res = await Promise.race([
        forwardRequest(incoming, ["shared", "report"], fetch, ENV(`http://127.0.0.1:${port}`)),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("proxy waited for the body")), 3000),
        ),
      ]);
      expect(res.status).toBe(429);
    } finally {
      close();
      api.closeAllConnections();
      await new Promise((resolve) => api.close(resolve));
    }
  });
});

describe("every /api answer carries the API's security headers (ARENA-012b, GPT on #60)", () => {
  const expectSecure = (response: Response) => {
    for (const [name, value] of Object.entries(API_PROXY_SECURITY_HEADERS)) {
      expect(response.headers.get(name), name).toBe(value);
    }
  };

  it("on the proxy's own 503 (no API_INTERNAL_URL)", async () => {
    expectSecure(await forwardRequest(request("me"), ["me"], fetch, ENV()));
  });

  it("on an unreachable upstream: a 502 problem, not an HTML 500 (real closed port)", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const response = await forwardRequest(
      request("me"),
      ["me"],
      fetch,
      ENV(`http://127.0.0.1:${port}`),
    );
    expect(response.status).toBe(502);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expectSecure(response);
  });

  it("on a forwarded answer, even when the upstream sent none, with one value each", async () => {
    const upstream = new Response("{}", {
      status: 200,
      headers: { "content-type": "application/json", "content-security-policy": "default-src *" },
    });
    const response = await forwardRequest(
      request("me"),
      ["me"],
      fakeFetch(upstream),
      ENV("http://api:3001"),
    );
    expectSecure(response);
  });

  it("on a malformed API_INTERNAL_URL: a 503 problem, nothing thrown", async () => {
    const response = await forwardRequest(request("me"), ["me"], fetch, ENV("http://[bad"));
    expect(response.status).toBe(503);
    expectSecure(response);
  });

  it("on anything else that throws on the way (a broken request body)", async () => {
    const broken = new Request("http://localhost:3000/api/me", {
      method: "POST",
      body: new ReadableStream({
        start(controller) {
          controller.error(new Error("client went away"));
        },
      }),
      duplex: "half",
    } as RequestInit);
    const response = await forwardRequest(broken, ["me"], fetch, ENV("http://api:3001"));
    expect(response.status).toBe(502);
    expectSecure(response);
  });

  it("on the shared read path too", async () => {
    const response = await forwardRequest(
      request("shared/report", { method: "POST", body: "{}" }),
      ["shared", "report"],
      fakeFetch(new Response(null, { status: 404 })),
      ENV("http://api:3001"),
    );
    expectSecure(response);
  });
});
