import { Body, Controller, Get, Header, Param, Post, Query, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { LibraryService } from "./library.service";

@Controller()
@UseGuards(AuthGuard)
export class LibraryController {
  constructor(private readonly library: LibraryService) {}

  @Header("Cache-Control", "no-store")
  @Get("library")
  getLibrary(@CurrentAuth() auth: AuthContext) {
    return this.library.library(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("library/daily")
  getDailyArticle(@CurrentAuth() auth: AuthContext) {
    return this.library.daily(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("library/articles/:articleKey")
  getArticle(@CurrentAuth() auth: AuthContext, @Param("articleKey") articleKey: string) {
    return this.library.article(auth, articleKey);
  }

  @Header("Cache-Control", "no-store")
  @Get("library/reads")
  listArticleReads(
    @CurrentAuth() auth: AuthContext,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ) {
    return this.library.reads(auth, from, to);
  }

  @Header("Cache-Control", "no-store")
  @Post("library/reads")
  async recordArticleRead(
    @CurrentAuth() auth: AuthContext,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.library.recordRead(auth, body);
    res.status(result.created ? 201 : 200);
    return result.read;
  }
}
