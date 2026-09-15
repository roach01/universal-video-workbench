import { Body, Controller, Get, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { externalVideoProviderSchema, scailConfigInputSchema } from '@uvb/contracts';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { VideoIntegrationsService } from './video-integrations.service.js';

@Controller('video-integrations')
@UseGuards(JwtAuthGuard)
export class VideoIntegrationsController {
  constructor(private readonly integrations: VideoIntegrationsService) {}
  @Get('status') status(@CurrentUser() user: AuthenticatedUser) { return this.integrations.statuses(user.id); }
  @Get('scail/config') config(@CurrentUser() user: AuthenticatedUser) { return this.integrations.getConfig(user.id); }
  @Put('scail/config') update(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(scailConfigInputSchema)) input: z.infer<typeof scailConfigInputSchema>) { return this.integrations.updateConfig(user.id, input); }
  @Get(':provider/models') models(@Param('provider', new ZodValidationPipe(externalVideoProviderSchema)) provider: z.infer<typeof externalVideoProviderSchema>) { return this.integrations.models(provider); }
  @Get(':provider/model') model(@Param('provider', new ZodValidationPipe(externalVideoProviderSchema)) provider: z.infer<typeof externalVideoProviderSchema>, @Query('id') id: string) { return this.integrations.model(provider, id || ''); }
  @Post(':provider/quote') quote(@Param('provider', new ZodValidationPipe(externalVideoProviderSchema)) provider: z.infer<typeof externalVideoProviderSchema>, @Body(new ZodValidationPipe(z.object({ model: z.string(), parameters: z.record(z.string(), z.unknown()).optional() }))) input: { model: string }) { return this.integrations.quote(provider, input.model); }
}
