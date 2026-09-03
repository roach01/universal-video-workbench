import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AgentProductionController } from './agent-production.controller.js';
import { ProductionPlanCompiler } from './compiler/production-plan.compiler.js';
import { ProductionGateEngine } from './gates/production-gate.engine.js';
import { ProductionCapabilityRegistry } from './production-capability.registry.js';
import { ProductionIntentClassifier } from './production-intent-classifier.js';
import { ProductionOrchestrationService } from './production-orchestration.service.js';
import { ProductionPlanRepository } from './production-plan.repository.js';
import { ProductionRoleProfileRegistry } from './roles/role-profile.registry.js';

@Module({
  imports: [AuthModule],
  controllers: [AgentProductionController],
  providers: [
    ProductionPlanRepository,
    ProductionIntentClassifier,
    ProductionRoleProfileRegistry,
    ProductionCapabilityRegistry,
    ProductionPlanCompiler,
    ProductionGateEngine,
    ProductionOrchestrationService,
  ],
  exports: [
    ProductionPlanRepository,
    ProductionIntentClassifier,
    ProductionRoleProfileRegistry,
    ProductionCapabilityRegistry,
    ProductionPlanCompiler,
    ProductionGateEngine,
    ProductionOrchestrationService,
  ],
})
export class AgentProductionModule {}
