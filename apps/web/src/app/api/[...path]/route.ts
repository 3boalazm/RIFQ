import type { NextRequest } from "next/server";
import { forwardRequest } from "../../../lib/api-proxy";
import { proxyProblem } from "../../../lib/security-headers";

/**
 * In API builds, `/api/*` is forwarded at runtime, not by a rewrite — see `lib/api-proxy.ts` for why
 * (review finding 1) and what is carried across.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path: string[] }> };

async function handle(request: NextRequest, context: Context): Promise<Response> {
  // NEXT_PUBLIC_API_MODE is inlined at build time. Only an API build may read the upstream origin.
  if (process.env.NEXT_PUBLIC_API_MODE !== "api") {
    return proxyProblem(503, {
      title: "The mock build has no upstream API",
      code: "MOCK_BUILD_NO_UPSTREAM",
    });
  }
  const { path } = await context.params;
  return forwardRequest(request, path ?? []);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
export const HEAD = handle;
export const OPTIONS = handle;
