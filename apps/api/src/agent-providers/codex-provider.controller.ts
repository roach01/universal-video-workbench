import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Post, Put, UseGuards } from '@nestjs/common';
import { agentProxyInputSchema, codexProviderPreferencesInputSchema, type AgentProxyInput, type CodexProviderPreferencesInput } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CodexProviderService } from './codex-provider.service.js';

@Controller('agent-providers/codex')
@UseGuards(JwtAuthGuard)
export class CodexProviderController {
  constructor(private readonly providers: CodexProviderService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.providers.getStatus(user.id);
  }

  @Post()
  connect(@CurrentUser() user: AuthenticatedUser) {
    return this.providers.connect(user.id, false);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async disconnect(@CurrentUser() user: AuthenticatedUser): Promise<void> {
    await this.providers.disconnect(user.id);
  }

  @Post('connect/:loginId/cancel')
  @HttpCode(HttpStatus.NO_CONTENT)
  async cancel(@CurrentUser() user: AuthenticatedUser, @Param('loginId') loginId: string): Promise<void> {
    await this.providers.cancel(user.id, loginId);
  }

  @Get('models')
  models(@CurrentUser() user: AuthenticatedUser) {
    return this.providers.models(user.id);
  }

  @Put('preferences')
  preferences(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(codexProviderPreferencesInputSchema)) input: CodexProviderPreferencesInput,
  ) {
    return this.providers.savePreferences(user.id, input);
  }

  @Put('proxy')
  proxy(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(agentProxyInputSchema)) input: AgentProxyInput,
  ) {
    return this.providers.saveProxy(user.id, input);
  }
}
