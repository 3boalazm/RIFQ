import { Body, Controller, Get, HttpCode, Post, Param, Query, UseGuards } from "@nestjs/common";
import type { Attempt, MockCase, ReviewComment } from "@masaha/contracts";
import { ReviewService } from "./review.service";
import { CreateCommentDto } from "./dto";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { PermissionGuard, RequireAnyPermission, RequirePermission } from "../auth/permission.guard";

@Controller()
@UseGuards(AuthGuard, PermissionGuard)
export class ReviewController {
  constructor(private readonly review: ReviewService) {}

  @Get("review/mock-cases")
  @RequirePermission("review.comment")
  async mockCases(): Promise<MockCase[]> {
    return this.review.mockCases();
  }

  @Post("review/mock-cases/:caseId/attempts")
  @RequirePermission("review.comment")
  async startAttempt(
    @CurrentAuth() auth: AuthContext,
    @Param("caseId") caseId: string,
  ): Promise<Attempt> {
    return this.review.startAttempt(auth, caseId);
  }

  @Post("review/comments")
  @HttpCode(201)
  @RequirePermission("review.comment")
  async createComment(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateCommentDto,
  ): Promise<ReviewComment> {
    return this.review.createComment(auth, dto);
  }

  @Get("review/comments")
  @RequireAnyPermission("review.comment", "content.approve")
  async listComments(
    @CurrentAuth() auth: AuthContext,
    @Query("attemptId") attemptId?: string,
    @Query("itemKey") itemKey?: string,
    @Query("assessmentVersionId") assessmentVersionId?: string,
  ): Promise<ReviewComment[]> {
    return this.review.listComments(auth, {
      ...(attemptId ? { attemptId } : {}),
      ...(itemKey ? { itemKey } : {}),
      ...(assessmentVersionId ? { assessmentVersionId } : {}),
    });
  }
}
