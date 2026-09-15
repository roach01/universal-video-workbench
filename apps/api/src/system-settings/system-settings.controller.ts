import { Body, Controller, Get, HttpStatus, Put, UseGuards } from '@nestjs/common';
import {
  skillNetworkPolicySchema,
  webAccessPolicySchema,
  type SkillNetworkPolicy,
  type WebAccessPolicy,
} from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { DomainError } from '../common/domain-error.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

@Controller('system-settings/network-policies')
@UseGuards(JwtAuthGuard)
export class SystemSettingsController {
  constructor(private readonly serverConfig: ServerConfigService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    this.assertAdmin(user);
    return this.serverConfig.getNetworkPolicies();
  }

  @Put('web')
  updateWeb(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(webAccessPolicySchema)) input: WebAccessPolicy,
  ) {
    this.assertAdmin(user);
    return this.serverConfig.replaceNetworkPolicyGroup('web', input);
  }

  @Put('skills')
  updateSkills(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(skillNetworkPolicySchema)) input: SkillNetworkPolicy,
  ) {
    this.assertAdmin(user);
    return this.serverConfig.replaceNetworkPolicyGroup('skills', input);
  }

  private assertAdmin(user: AuthenticatedUser): void {
    if (user.role !== 'ADMIN') throw new DomainError('ADMIN_REQUIRED', '只有管理员可以查看或修改服务器网络策略', HttpStatus.FORBIDDEN);
  }
}
