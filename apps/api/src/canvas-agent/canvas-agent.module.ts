import { Module } from '@nestjs/common';
import { AgentProvidersModule } from '../agent-providers/agent-providers.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AssetsModule } from '../assets/assets.module.js';
import { GenerationDefaultsModule } from '../generation-defaults/generation-defaults.module.js';
import { ImageProviderConfigsModule } from '../image-provider-configs/image-provider-configs.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { ProjectsModule } from '../projects/projects.module.js';
import { TextProviderConfigsModule } from '../text-provider-configs/text-provider-configs.module.js';
import { CanvasAgentController } from './canvas-agent.controller.js';
import { CanvasAgentService } from './canvas-agent.service.js';
import { CanvasAgentToolsService } from './canvas-agent-tools.service.js';
import { MusicLookupService } from './music-lookup.service.js';
import { MusicCanvasService } from './music-canvas.service.js';
import { CanvasAudioService } from './canvas-audio.service.js';

@Module({
  imports: [AuthModule, AgentProvidersModule, AssetsModule, GenerationDefaultsModule, ImageProviderConfigsModule, ProvidersModule, ProjectsModule, TextProviderConfigsModule],
  controllers: [CanvasAgentController], providers: [CanvasAgentService, CanvasAgentToolsService, MusicLookupService, MusicCanvasService, CanvasAudioService],
})
export class CanvasAgentModule {}
