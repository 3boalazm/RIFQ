import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { Response } from "express";
import type { Problem, ProblemCode } from "@masaha/contracts";

/** RFC 9457 problem+json error. `code` carries the machine-readable reason from the contract. */
export class ProblemError extends HttpException {
  /** Optional HTTP response headers (e.g. `Retry-After` on a 429). */
  readonly headers?: Record<string, string>;

  constructor(
    readonly problem: Required<Pick<Problem, "type" | "status">> &
      Problem & { code?: ProblemCode; attemptsLeft?: number },
    headers?: Record<string, string>,
  ) {
    super(problem, problem.status);
    this.headers = headers;
  }

  static of(
    status: number,
    title: string,
    code?: ProblemCode,
    detail?: string,
    type = "about:blank",
  ): ProblemError {
    return new ProblemError({
      type,
      title,
      status,
      ...(code ? { code } : {}),
      ...(detail ? { detail } : {}),
    });
  }

  static notFound(what = "resource"): ProblemError {
    return ProblemError.of(404, `not found: ${what}`);
  }

  /**
   * A real attempt has no result before it is submitted. The contract's result reads only name 200
   * and 404 (`GET /attempts/{attemptId}/result`, `GET /assessment/result`), and a result that does
   * not exist yet *is* not found — never a lazily computed one.
   */
  static resultNotSubmitted(): ProblemError {
    return ProblemError.of(
      404,
      "not found: result",
      undefined,
      "The attempt has not been submitted; its result does not exist yet.",
    );
  }

  static unauthorized(): ProblemError {
    return ProblemError.of(401, "authentication required");
  }

  static forbidden(code: ProblemCode = "PERMISSION_DENIED"): ProblemError {
    return ProblemError.of(403, "permission denied", code);
  }

  static gone(code: ProblemCode = "INVITE_EXPIRED"): ProblemError {
    return ProblemError.of(410, "invite expired or already used", code);
  }

  static conflict(title: string, code?: ProblemCode): ProblemError {
    return ProblemError.of(409, title, code);
  }

  static unprocessable(title: string, code?: ProblemCode): ProblemError {
    return ProblemError.of(422, title, code);
  }

  static consentsRequired(): ProblemError {
    return ProblemError.of(409, "consents required", "CONSENT_VERSION_STALE");
  }

  static tooMany(): ProblemError {
    return ProblemError.of(429, "too many requests");
  }

  /** One-way pathway: a REFERRAL_ACTIVE subject may not start or change a self-guided plan. */
  static pathwayReferralActive(): ProblemError {
    return ProblemError.of(
      409,
      "self-guided pathway is closed (REFERRAL_ACTIVE)",
      "PATHWAY_REFERRAL_ACTIVE",
      "This subject was moved to referral; the self-guided plan is unavailable.",
    );
  }

  /** A staff account is not a participant: the participant surface refuses it before anything else. */
  static participantOnly(): ProblemError {
    return ProblemError.of(
      403,
      "participants only",
      "PARTICIPANT_ONLY",
      "This account holds a staff role; the participant self-assessment is not available to it.",
    );
  }

  /** An attempt closed without submission: answers cannot change and it cannot be submitted. */
  static attemptClosed(): ProblemError {
    return ProblemError.of(
      409,
      "attempt is closed",
      "ATTEMPT_CLOSED",
      "The attempt was closed without submission; answers can no longer change and it cannot be submitted.",
    );
  }

  /** The start was sent for a version other than the one a start would pin now (D36). */
  static audienceStale(): ProblemError {
    return ProblemError.of(
      409,
      "audience is stale",
      "AUDIENCE_STALE",
      "A new assessment version was published after the gate was shown; nothing was stored. Load the gate again.",
    );
  }

  /** The caller's own attempt has no result yet (in progress or closed without submission). */
  static attemptNotSubmitted(): ProblemError {
    return ProblemError.of(
      409,
      "attempt not submitted",
      "ATTEMPT_NOT_SUBMITTED",
      "This attempt has no result: it was not submitted.",
    );
  }

  /** The participant surface does not exist in the review build (contract 005 block rules). */
  static participantSurfaceDisabled(): ProblemError {
    return ProblemError.of(
      403,
      "participant surface is disabled in this build",
      "PARTICIPANT_SURFACE_DISABLED",
      "This server runs in review mode: participant assessment is not reachable (REVIEW_BUILD).",
    );
  }

  /** Under-18 is refused before anything is stored, and the client ends the flow (AGENTS §9). */
  static under18(): ProblemError {
    return ProblemError.of(
      403,
      "participants must be adults",
      "UNDER_18",
      "This assessment is for adults only; nothing was stored.",
    );
  }

  /** Answers are closed after submit; a repeat submit is idempotent but a save is refused. */
  static attemptSubmitted(): ProblemError {
    return ProblemError.of(
      409,
      "attempt already submitted",
      "ATTEMPT_SUBMITTED",
      "The attempt was submitted; its answers can no longer change.",
    );
  }

  /** Required items still unanswered, named in presentation order (contract ATTEMPT_INCOMPLETE). */
  static attemptIncomplete(items: string[]): ProblemError {
    return new ProblemError({
      type: "about:blank",
      title: "attempt incomplete",
      status: 409,
      code: "ATTEMPT_INCOMPLETE",
      detail: "Required items are still unanswered.",
      items,
    });
  }

  /**
   * The whole answer batch was refused and none of it was saved: `items` names every rejected key
   * — unknown in the pinned version, or a value outside its kind/scale/options.
   */
  static answerRejected(items: string[]): ProblemError {
    return new ProblemError({
      type: "about:blank",
      title: "answers rejected",
      status: 422,
      code: "ANSWER_REJECTED",
      detail: "The batch was refused as a whole; no answer was saved.",
      items,
    });
  }

  /** A registration operation was called by a registered or staff account (D37). */
  static notGuest(): ProblemError {
    return ProblemError.of(
      403,
      "a guest account is required",
      "NOT_GUEST",
      "This account holds an email (or a staff role); registration operations are for guests only.",
    );
  }

  /** An abuse limit or the verification guess budget is exhausted; try again after Retry-After. */
  static verificationLocked(retryAfterSeconds: number): ProblemError {
    return new ProblemError(
      {
        type: "about:blank",
        title: "too many attempts",
        status: 429,
        code: "VERIFICATION_LOCKED",
        detail:
          "A budget of the participant registration flow is exhausted. Try again after the Retry-After interval.",
      },
      { "Retry-After": String(Math.max(1, Math.ceil(retryAfterSeconds))) },
    );
  }

  /** No pending registration exists for this guest (never registered, or consumed/replaced). */
  static noPendingRegistration(): ProblemError {
    return ProblemError.of(
      404,
      "no pending registration",
      "NO_PENDING_REGISTRATION",
      "There is no pending registration for this account.",
    );
  }

  /** The pending registration's code has expired (15 minutes). */
  static verificationCodeExpired(): ProblemError {
    return ProblemError.of(
      410,
      "verification code expired",
      "VERIFICATION_CODE_EXPIRED",
      "The code is valid for 15 minutes. Request a new one.",
    );
  }

  /** A wrong code: `attemptsLeft` is the number of wrong entries left before the code burns. */
  static verificationCodeInvalid(attemptsLeft: number): ProblemError {
    return new ProblemError({
      type: "about:blank",
      title: "verification code invalid",
      status: 422,
      code: "VERIFICATION_CODE_INVALID",
      detail: "The code does not match.",
      attemptsLeft,
    });
  }

  /**
   * At verification only: the address was registered by another account after the code was sent.
   * The caller proved the mailbox; nothing changes.
   */
  static emailTaken(): ProblemError {
    return ProblemError.of(
      409,
      "email already registered",
      "EMAIL_TAKEN",
      "This address was registered by another account after the code was sent. Nothing changed.",
    );
  }

  /** No mail transport is configured on this server; nothing was stored. */
  static emailUnavailable(): ProblemError {
    return ProblemError.of(
      503,
      "email unavailable",
      "EMAIL_UNAVAILABLE",
      "This server cannot send email right now; nothing was stored.",
    );
  }

  /** A result was requested by a caller whose email is not verified (D37). */
  static emailVerificationRequired(): ProblemError {
    return ProblemError.of(
      403,
      "email verification required",
      "EMAIL_VERIFICATION_REQUIRED",
      "Register and verify an email to see the result.",
    );
  }

  static badRequest(title: string): ProblemError {
    return ProblemError.of(400, title);
  }
}

const isProblemLike = (value: unknown): value is Problem =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  "title" in value &&
  "status" in value;

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger(ProblemFilter.name);

  catch(raw: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();

    if (isProblemLike(raw)) {
      const headers = (raw as unknown as ProblemError).headers;
      if (headers) for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
      // Contract 0.10.0-draft: every response in /tracking (including middleware errors) carries no-store.
      res.setHeader("Cache-Control", "no-store");
      res.status(raw.status).type("application/problem+json").send(raw);
      return;
    }
    const exception: unknown = raw;

    if (exception instanceof HttpException) {
      const http = exception as HttpException;
      const status = http.getStatus();
      const payload = http.getResponse();
      // ProblemError carries optional HTTP headers (e.g. Retry-After for a 429); apply them here.
      if (exception instanceof ProblemError && exception.headers) {
        for (const [name, value] of Object.entries(exception.headers)) res.setHeader(name, value);
      }
      // Every response carries no-store (D36, contract 0.10.0-draft).
      res.setHeader("Cache-Control", "no-store");
      // ProblemError already carries a full RFC 9457 body (including `code`): pass it through.
      if (isProblemLike(payload)) {
        res.status(status).type("application/problem+json").send(payload);
        return;
      }
      // class-validator produces { message: string[] } (property names and constraints): keep it in
      // `detail`. A plain-string 400 is the body parser's own message, which quotes the submitted
      // body ('Unexpected token …, "<body>" is not valid JSON') — never echoed (contract 0.10.0-draft:
      // rejected input is never returned), so it becomes a fixed sentence.
      const message = typeof payload === "string" ? payload : (payload as { message?: unknown }).message;
      const detail = Array.isArray(message)
        ? (message as string[]).join("; ")
        : status === HttpStatus.BAD_REQUEST
          ? "The request body is not valid JSON or not an object."
          : (message as string | undefined);
      res
        .status(status)
        .type("application/problem+json")
        .send({
          type: "about:blank",
          title: status === HttpStatus.BAD_REQUEST ? "request validation failed" : http.message,
          status,
          ...(detail ? { detail } : {}),
        });
      return;
    }

    this.logger.error(exception instanceof Error ? (exception as Error).stack : String(exception));
    res.setHeader("Cache-Control", "no-store");
    res
      .status(500)
      .type("application/problem+json")
      .send({ type: "about:blank", title: "internal error", status: 500 });
  }
}
