import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AgentProductionController } from './agent-production.controller.js';
import { ProductionPlanRepository } from './production-plan.repository.js';

@Module({
  imports: [AuthModule],
  controllers: [AgentProductionController],
  providers: [ProductionPlanRepository],
  exports: [ProductionPlanRepository],
})
export class AgentProductionModule {}
