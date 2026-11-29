import { Module } from "@nestjs/common";
import { ExercisesController } from "./exercises.controller";
import { ExercisesService } from "./exercises.service";
import { VersionsService } from "../versions/versions.service";

@Module({
  controllers: [ExercisesController],
  providers: [ExercisesService, VersionsService],
})
export class ExercisesModule {}
