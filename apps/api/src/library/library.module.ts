import { Module } from "@nestjs/common";
import { LibraryController } from "./library.controller";
import { LibraryService } from "./library.service";
import { VersionsService } from "../versions/versions.service";

@Module({
  controllers: [LibraryController],
  providers: [LibraryService, VersionsService],
})
export class LibraryModule {}
