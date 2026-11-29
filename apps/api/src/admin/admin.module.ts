import { CommentExportController } from "./comment-export.controller";
import { LifecycleService } from "../versions/lifecycle.service";
import { VersionsController } from "./versions.controller";
import { Module } from "@nestjs/common";
import { AdminController } from "./admin.controller";

@Module({
  controllers: [AdminController, VersionsController, CommentExportController],
  providers: [LifecycleService],
})
export class AdminModule {}
