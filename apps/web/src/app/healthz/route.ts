import { NextResponse } from "next/server";

/** Web healthcheck used by deploy/compose.yaml. Reports the image version (APP_VERSION). */
export function GET() {
  return NextResponse.json(
    { status: "ok", version: process.env.APP_VERSION ?? "dev" },
    { headers: { "cache-control": "no-store" } },
  );
}
