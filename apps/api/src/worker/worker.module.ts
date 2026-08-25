import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AssetsModule } from '../assets/assets.module.js';
import { parseEnvironment, rootEnvPath } from '../config/environment.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { RunExecutorService } from './run-executor.service.js';
import { RunWorkerService } from './run-worker.service.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: rootEnvPath, validate: parseEnvironment }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AssetsModule,
    ProvidersModule,
  ],
  providers: [RunExecutorService, RunWorkerService],
})
export class WorkerModule {}
