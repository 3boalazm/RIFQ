import { Module } from "@nestjs/common";
import { ParticipantController } from "./participant.controller";
import { ParticipantService } from "./participant.service";
import { ResultService } from "../review/result.service";
import { PathwayService } from "../review/pathway.service";
import { VersionsService } from "../versions/versions.service";

/**
 * The participant assessment module (ARENA-005a). It reuses the reviewer module's evaluation
 * services instead of re-implementing them: the engine, the version pin and the pathway transition
 * have exactly one implementation in this API.
 */
@Module({
  controllers: [ParticipantController],
  providers: [ParticipantService, ResultService, PathwayService, VersionsService],
})
export class ParticipantModule {}
