import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './auth/auth.module.js';
import { ProvidersModule } from './providers/providers.module.js';
import { VideoIntegrationsController } from './providers/video-integrations.controller.js';
import { AutoDlConfigModule } from './autodl-config/autodl-config.module.js';
import { AgentProvidersModule } from './agent-providers/agent-providers.module.js';
import { AgentProductionModule } from './agent-production/agent-production.module.js';
import { AgentSessionsModule } from './agent-sessions/agent-sessions.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { CapabilitiesModule } from './capabilities/capabilities.module.js';
import { ComfyUiConfigsModule } from './comfyui-configs/comfyui-configs.module.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { parseEnvironment, rootEnvPath } from './config/environment.js';
import { HealthController } from './health.controller.js';
import { GenerationDefaultsModule } from './generation-defaults/generation-defaults.module.js';
import { ImageProviderConfigsModule } from './image-provider-configs/image-provider-configs.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PromptOptimizationsModule } from './prompt-optimizations/prompt-optimizations.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { RunsModule } from './runs/runs.module.js';
import { ServerConfigModule } from './server-config/server-config.module.js';
import { SetupModule } from './setup/setup.module.js';
import { SetupRequiredGuard } from './setup/setup-required.guard.js';
import { SkillsModule } from './skills/skills.module.js';
import { TextProviderConfigsModule } from './text-provider-configs/text-provider-configs.module.js';
import { SystemSettingsModule } from './system-settings/system-settings.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: rootEnvPath, validate: parseEnvironment }),
    ServerConfigModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    SetupModule,
    AuthModule,
    ProvidersModule,
    AutoDlConfigModule,
    AgentProvidersModule,
    AgentProductionModule,
    AgentSessionsModule,
    AssetsModule,
    ProjectsModule,
    PromptOptimizationsModule,
    RunsModule,
    SkillsModule,
    TextProviderConfigsModule,
    ImageProviderConfigsModule,
    ComfyUiConfigsModule,
    GenerationDefaultsModule,
    SystemSettingsModule,
    CapabilitiesModule,
  ],
  controllers: [HealthController, VideoIntegrationsController],
  providers: [{ provide: APP_GUARD, useClass: SetupRequiredGuard }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*path}');
  }
}
