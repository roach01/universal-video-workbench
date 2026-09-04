import { Module } from '@nestjs/common';
import { AssetsModule } from '../assets/assets.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { CanvasArtifactArchiveTokenService } from './canvas-artifact-archive-token.service.js';
import { CanvasArtifactDownloadsController, RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';

@Module({
  imports: [AuthModule, AssetsModule],
  controllers: [RunsController, CanvasArtifactDownloadsController],
  providers: [RunsService, CanvasArtifactArchiveTokenService],
  exports: [RunsService],
})
export class RunsModule {}
