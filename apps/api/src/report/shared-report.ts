import type { NextFunction, Request, Response } from "express";
import { ProblemError } from "../common/problem";
import { renderReportPdf } from "./report-pdf";
import {
  invalidRequest,
  objectBody,
  rateLimited,
  ADDRESS_LIMIT,
  ReportService,
  type SharedKind,
} from "./report.service";

const ROUTES: Record<string, SharedKind> = {
  "/api/shared/report": "view",
  "/api/shared/report/pdf": "pdf",
};
const MAX_BODY = 2048;

/**
 * The two shared reads (readSharedReport, readSharedReportPdf), served by plain Express BEFORE the
 * global JSON parser, the session middleware and Nest's routing (contract 0.14.0-draft):
 *
 *  - no session: cookies and CSRF headers are ignored, never resolved;
 *  - order: 403 PARTICIPANT_SURFACE_DISABLED → 429 for the client address → the body is read and
 *    parsed here (malformed JSON → a generic 400, no parser message) → 400 schema → lookup → 404
 *    SHARE_NOT_AVAILABLE (one answer for unknown, expired, revoked) → 429 for a usable grant only;
 *  - the body carries the token: it is never logged, traced or put in an error; errors here are
 *    logged without the request at all;
 *  - every response: `Cache-Control: no-store` and `Referrer-Policy: no-referrer`.
 */
export function sharedReportHandler(resolve: () => ReportService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const path = req.path.replace(/\/+$/, "");
    const kind = ROUTES[req.baseUrl + path] ?? ROUTES[path];
    if (!kind) return next();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.method !== "POST") {
      send(res, ProblemError.of(405, "method not allowed"));
      return;
    }
    void handle(resolve(), req, res, kind).catch(() => {
      // Deliberately no logging of the error object: it could carry request data.
      if (!res.headersSent) send(res, ProblemError.of(500, "internal error"));
    });
  };
}

async function handle(
  reports: ReportService,
  req: Request,
  res: Response,
  kind: SharedKind,
): Promise<void> {
  if (reports.reviewBuild) {
    drain(req);
    return send(res, ProblemError.participantSurfaceDisabled());
  }
  if (!reports.takeAddress(req.ip ?? "unknown")) {
    drain(req);
    return send(res, rateLimited(ADDRESS_LIMIT.windowMs / 1000));
  }
  const raw = await readBody(req);
  let body: unknown;
  try {
    if (raw === null) throw new Error("too large");
    body = JSON.parse(raw);
  } catch {
    return send(
      res,
      ProblemError.of(
        400,
        "request validation failed",
        undefined,
        "The request body is not valid JSON or not an object.",
      ),
    );
  }
  try {
    const input = objectBody(body, ["token"]);
    if (typeof input.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(input.token))
      throw invalidRequest(["/token"]);
    // The body is produced inside the grant's lock; the read counts as served only if it exists.
    const payload = await reports.resolveShared(input.token, kind, async (grant, db) => {
      const report = await reports.buildReport(grant.subjectId, db);
      return kind === "pdf"
        ? renderReportPdf(report)
        : Buffer.from(JSON.stringify({ expiresAt: grant.expiresAt.toISOString(), report }), "utf8");
    });
    res.status(200);
    if (kind === "pdf") {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", 'attachment; filename="report.pdf"');
    } else res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(payload);
  } catch (error) {
    if (error instanceof ProblemError) return send(res, error);
    throw error;
  }
}

function send(res: Response, error: ProblemError): void {
  for (const [name, value] of Object.entries(error.headers ?? {})) res.setHeader(name, value);
  res
    .status(error.problem.status)
    .type("application/problem+json")
    .send(JSON.stringify(error.problem));
}

/** Reads at most MAX_BODY bytes; null when larger. */
function readBody(req: Request): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("end", () => resolve(tooLarge ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** Lets a refused request's body flow away without reading it into memory. */
function drain(req: Request): void {
  req.resume();
}
