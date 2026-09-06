import { MvMusicAnalysisService } from '../mv/mv-music-analysis.service.js';
import { RunsModule } from '../runs/runs.module.js';
import { MvToolsService } from '../mv/mv-tools.service.js';
import { MvReviewService } from '../mv/mv-review.service.js';
import { Module } from '@nestjs/common';
import { AgentProvidersModule } from '../agent-providers/agent-providers.module.js';
import { AgentProductionModule } from '../agent-production/agent-production.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AssetsModule } from '../assets/assets.module.js';
import { TextProviderConfigsModule } from '../text-provider-configs/text-provider-configs.module.js';
import { AgentSessionRecoveryService } from './agent-session-recovery.service.js';
import { AgentSessionStore } from './agent-session.store.js';
import { AgentSessionsController } from './agent-sessions.controller.js';
import { AgentSessionsService } from './agent-sessions.service.js';

@Module({
  imports: [RunsModule, AuthModule, AgentProvidersModule, AgentProductionModule, TextProviderConfigsModule, AssetsModule],
  controllers: [AgentSessionsController],
  providers: [MvMusicAnalysisService, MvReviewService, MvToolsService, AgentSessionStore, AgentSessionsService, AgentSessionRecoveryService],
  exports: [AgentSessionStore, AgentSessionsService],
})
export class AgentSessionsModule {}
