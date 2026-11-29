import { Body, Controller, Get, Header, Post, Put, Query, UseGuards } from "@nestjs/common";
import { AuthGuard, CurrentAuth, type AuthContext } from "../auth/auth-context";
import { ExercisesService } from "./exercises.service";

@Controller()
@UseGuards(AuthGuard)
export class ExercisesController {
  constructor(private readonly exercises: ExercisesService) {}

  @Header("Cache-Control", "no-store")
  @Get("exercises")
  library(@CurrentAuth() auth: AuthContext) {
    return this.exercises.library(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("exercises/sessions")
  sessions(
    @CurrentAuth() auth: AuthContext,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ) {
    return this.exercises.sessions(auth, from, to);
  }

  @Header("Cache-Control", "no-store")
  @Post("exercises/sessions")
  recordSession(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.exercises.recordSession(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Get("exercises/adherence")
  adherence(@CurrentAuth() auth: AuthContext) {
    return this.exercises.adherence(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("emergency/tools")
  emergencyTools(@CurrentAuth() auth: AuthContext) {
    return this.exercises.emergencyTools(auth);
  }

  @Header("Cache-Control", "no-store")
  @Get("emergency/uses")
  emergencyUses(
    @CurrentAuth() auth: AuthContext,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ) {
    return this.exercises.emergencyUses(auth, from, to);
  }

  @Header("Cache-Control", "no-store")
  @Post("emergency/uses")
  recordEmergencyUse(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.exercises.recordEmergencyUse(auth, body);
  }

  @Header("Cache-Control", "no-store")
  @Get("participant/preferences")
  preferences(@CurrentAuth() auth: AuthContext) {
    return this.exercises.preferences(auth);
  }

  @Header("Cache-Control", "no-store")
  @Put("participant/preferences")
  putPreferences(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.exercises.putPreferences(auth, body);
  }
}
