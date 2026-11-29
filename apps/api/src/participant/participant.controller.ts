import {
  Controller,
  Get,
  Header,
  Param,
  Post,
  Put,
  Body,
  HttpCode,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type {
  AssessmentAttemptDetail,
  AttemptItems,
  ParticipantResult,
  Schemas,
  SubmissionReceived,
} from "@masaha/contracts";
import { STAFF_ROLES } from "@masaha/assessment";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { ProblemError } from "../common/problem";
import { ParticipantService } from "./participant.service";

/**
 * The participant self-assessment surface (ARENA-005a, contract 005).
 *
 * No permission guard: this is the participant path, not the review path (contract: "permission
 * review.comment NOT required"). Every operation still runs the two gates the service enforces —
 * 401 from `AuthGuard`, then `PARTICIPANT_SURFACE_DISABLED` in the review build — before it looks
 * at any resource. Every response is `Cache-Control: no-store` (contract 0.8.0-draft, D36).
 */
@Controller("assessment")
@UseGuards(AuthGuard)
export class ParticipantController {
  constructor(private readonly participant: ParticipantService) {}

  /**
   * The three participant gates, in the contract's fixed order (401 comes from AuthGuard):
   * the surface, a staff-account refusal, then the privacy-notice consent. Answering a staff
   * account with a consent challenge it cannot satisfy would be a lie, so the consent check runs
   * strictly after PARTICIPANT_ONLY and before the resource is read.
   */
  private assertGates(auth: AuthContext): void {
    this.participant.assertSurface();
    if (auth.roles.some((role) => (STAFF_ROLES as readonly string[]).includes(role))) {
      throw ProblemError.participantOnly();
    }
    if (auth.pendingConsents.length > 0) throw ProblemError.consentsRequired();
  }

  /**
   * Results need a verified email (D37): a caller whose email is not verified gets 403
   * EMAIL_VERIFICATION_REQUIRED. Runs after the consent check and before any attempt is read.
   */
  private assertVerified(auth: AuthContext): void {
    if (!auth.emailVerified) throw ProblemError.emailVerificationRequired();
  }

  @Header("Cache-Control", "no-store")
  @Post("attempts")
  async start(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
  ): Promise<AssessmentAttemptDetail> {
    this.assertGates(auth);
    return this.participant.start(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Get("attempts")
  async list(@CurrentAuth() auth: AuthContext): Promise<AssessmentAttemptDetail[]> {
    this.assertGates(auth);
    return this.participant.list(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("attempts/:attemptId/items")
  async items(
    @CurrentAuth() auth: AuthContext,
    @Param("attemptId") attemptId: string,
  ): Promise<AttemptItems> {
    this.assertGates(auth);
    return this.participant.items(auth, attemptId);
  }

  @Header("Cache-Control", "no-store")
  @Put("attempts/:attemptId/items")
  async saveAnswers(
    @CurrentAuth() auth: AuthContext,
    @Param("attemptId") attemptId: string,
    @Body() body: unknown,
  ): Promise<AttemptItems> {
    this.assertGates(auth);
    return this.participant.saveAnswers(auth, attemptId, body);
  }

  /**
   * 200 with the result for a caller whose email is verified at the time of THIS call; 202
   * SubmissionReceived (no clinical content) for everyone else — first submit or repeat, whatever
   * was stored (contract 0.9.0-draft, D37). The attempt is evaluated and stored either way.
   */
  @Header("Cache-Control", "no-store")
  @Post("attempts/:attemptId/submit")
  @HttpCode(200)
  async submit(
    @CurrentAuth() auth: AuthContext,
    @Param("attemptId") attemptId: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ParticipantResult | SubmissionReceived> {
    this.assertGates(auth);
    const { attemptId: id, result } = await this.participant.submit(auth, attemptId);
    if (result === null) {
      res.status(202);
      return { attemptId: id, status: "submitted", emailVerificationRequired: true };
    }
    return result;
  }

  @Header("Cache-Control", "no-store")
  @Get("audience")
  async audience(@CurrentAuth() auth: AuthContext): Promise<Schemas["ParticipantAudience"]> {
    this.assertGates(auth);
    return this.participant.audience();
  }

  @Header("Cache-Control", "no-store")
  @Get("attempts/:attemptId/result")
  async attemptResult(
    @CurrentAuth() auth: AuthContext,
    @Param("attemptId") attemptId: string,
  ): Promise<ParticipantResult> {
    this.assertGates(auth);
    this.assertVerified(auth);
    return this.participant.attemptResult(auth, attemptId);
  }

  @Header("Cache-Control", "no-store")
  @Get("result")
  async result(@CurrentAuth() auth: AuthContext): Promise<ParticipantResult> {
    this.assertGates(auth);
    this.assertVerified(auth);
    return this.participant.currentResult(auth);
  }

  @Header("Cache-Control", "no-store")
  @Post("reassessments")
  async reassess(@CurrentAuth() auth: AuthContext): Promise<AssessmentAttemptDetail> {
    this.assertGates(auth);
    return this.participant.reassess(auth);
  }
}
