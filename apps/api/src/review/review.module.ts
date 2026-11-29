import { Module } from "@nestjs/common";
import { ReviewController } from "./review.controller";
import { AttemptsController } from "./attempts.controller";
import { ReviewService } from "./review.service";
import { VersionsService } from "../versions/versions.service";
import { ResultService } from "./result.service";
import { PathwayService } from "./pathway.service";

@Module({
  controllers: [ReviewController, AttemptsController],
  providers: [ReviewService, VersionsService, ResultService, PathwayService],
  exports: [ReviewService, VersionsService],
})
export class ReviewModule {}
