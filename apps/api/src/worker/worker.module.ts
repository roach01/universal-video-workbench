import { AgentProvidersModule } from '../agent-providers/agent-providers.module.js';
import { H3QualityService } from './h3-quality.service.js';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AssetsModule } from '../assets/assets.module.js';
import { AutoDlConfigModule } from '../autodl-config/autodl-config.module.js';
import { parseEnvironment, rootEnvPath } from '../config/environment.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { PromptOptimizationsModule } from '../prompt-optimizations/prompt-optimizations.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { RunExecutorService } from './run-executor.service.js';
import { RunWorkerService } from './run-worker.service.js';
import { ServerConfigModule } from '../server-config/server-config.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: rootEnvPath, validate: parseEnvironment }),
    ServerConfigModule,
    ScheduleModule.forRoot(),
    PrismaModule,
    AssetsModule,
    AgentProvidersModule,
    AutoDlConfigModule,
    PromptOptimizationsModule,
    ProvidersModule,
  ],
  providers: [H3QualityService, RunExecutorService, RunWorkerService],
})
export class WorkerModule {}
