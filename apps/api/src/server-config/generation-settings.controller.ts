import { Body, Controller, Get, HttpStatus, Put, UseGuards } from '@nestjs/common';
import { generationSettingsSchema, type GenerationSettings } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { DomainError } from '../common/domain-error.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ServerConfigService } from './server-config.service.js';

@Controller('system-settings/generation')
@UseGuards(JwtAuthGuard)
export class GenerationSettingsController {
  constructor(private readonly serverConfig: ServerConfigService) {}

  @Get()
  async get() {
    await this.serverConfig.load();
    return this.serverConfig.getGenerationSettings();
  }

  @Put()
  update(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(generationSettingsSchema)) input: GenerationSettings) {
    if (user.role !== 'ADMIN') throw new DomainError('ADMIN_REQUIRED', '只有管理员可以修改生成任务并发数', HttpStatus.FORBIDDEN);
    return this.serverConfig.updateGenerationSettings(input);
  }
}
