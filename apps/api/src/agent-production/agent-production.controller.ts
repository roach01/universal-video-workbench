import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ProductionPlanRepository } from './production-plan.repository.js';

@Controller('agent-sessions/:sessionId')
@UseGuards(JwtAuthGuard)
export class AgentProductionController {
  constructor(private readonly productionPlans: ProductionPlanRepository) {}

  @Get('production-plan')
  getPlan(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.productionPlans.getLatestPlan(user.id, sessionId);
  }

  @Get('artifacts')
  getArtifacts(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.productionPlans.listArtifacts(user.id, sessionId);
  }

  @Get('script-summary')
  getScriptSummary(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.productionPlans.scriptSummary(user.id, sessionId);
  }

  @Get('reviews')
  getReviews(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.productionPlans.listReviews(user.id, sessionId);
  }

  @Get('approvals')
  getApprovals(@CurrentUser() user: AuthenticatedUser, @Param('sessionId') sessionId: string) {
    return this.productionPlans.listApprovals(user.id, sessionId);
  }
}
