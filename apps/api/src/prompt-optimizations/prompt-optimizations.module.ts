import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { PromptOptimizationsController } from './prompt-optimizations.controller.js';
import { PromptOptimizationsService } from './prompt-optimizations.service.js';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [PromptOptimizationsController],
  providers: [PromptOptimizationsService],
  exports: [PromptOptimizationsService],
})
export class PromptOptimizationsModule {}
