import { MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from './auth/auth.module.js';
import { AssetsModule } from './assets/assets.module.js';
import { CapabilitiesModule } from './capabilities/capabilities.module.js';
import { ComfyUiConfigsModule } from './comfyui-configs/comfyui-configs.module.js';
import { RequestIdMiddleware } from './common/request-id.middleware.js';
import { parseEnvironment, rootEnvPath } from './config/environment.js';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { RunsModule } from './runs/runs.module.js';
import { SkillsModule } from './skills/skills.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: rootEnvPath, validate: parseEnvironment }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule,
    AuthModule,
    AssetsModule,
    ProjectsModule,
    RunsModule,
    SkillsModule,
    ComfyUiConfigsModule,
    CapabilitiesModule,
  ],
  controllers: [HealthController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes('{*path}');
  }
}
