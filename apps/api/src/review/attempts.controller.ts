import { Controller, Get, Param, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import type { ReviewTargets } from "@masaha/contracts";
import { PermissionGuard, RequirePermission } from "../auth/permission.guard";
import { ReviewService } from "./review.service";
import { ResultService } from "./result.service";

@Controller("attempts")
@UseGuards(AuthGuard)
export class AttemptsController {
  constructor(
    private readonly review: ReviewService,
    private readonly results: ResultService,
  ) {}

  /** Computed with the attempt's pinned version only; 404 for attempts the caller does not own. */
  @Get(":attemptId/result")
  async result(@CurrentAuth() auth: AuthContext, @Param("attemptId") attemptId: string) {
    const attempt = await this.review.attemptForSubject(auth.subjectId, attemptId);
    return this.results.forAttempt(auth, attempt);
  }

  @Get(":attemptId/review-targets")
  @UseGuards(PermissionGuard)
  @RequirePermission("review.comment")
  async reviewTargets(
    @CurrentAuth() auth: AuthContext,
    @Param("attemptId") attemptId: string,
  ): Promise<ReviewTargets> {
    return this.review.reviewTargets(auth.subjectId, attemptId);
  }
}
