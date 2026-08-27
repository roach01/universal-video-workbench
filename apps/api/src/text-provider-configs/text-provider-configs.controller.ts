import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import {
  createTextProviderConfigInputSchema,
  updateMediaNamingModelPreferenceInputSchema,
  updateTextProviderConfigInputSchema,
  type CreateTextProviderConfigInput,
  type UpdateMediaNamingModelPreferenceInput,
  type UpdateTextProviderConfigInput,
} from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { TextProviderConfigsService } from './text-provider-configs.service.js';

@Controller('text-provider-configs')
@UseGuards(JwtAuthGuard)
export class TextProviderConfigsController {
  constructor(private readonly configs: TextProviderConfigsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.configs.list(user.id);
  }

  @Get('media-naming-preference')
  mediaNamingPreference(@CurrentUser() user: AuthenticatedUser) {
    return this.configs.mediaNamingPreference(user.id);
  }

  @Put('media-naming-preference')
  updateMediaNamingPreference(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateMediaNamingModelPreferenceInputSchema)) input: UpdateMediaNamingModelPreferenceInput,
  ) {
    return this.configs.updateMediaNamingPreference(user.id, input);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createTextProviderConfigInputSchema)) input: CreateTextProviderConfigInput) {
    return this.configs.create(user.id, input);
  }

  @Patch(':configId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string, @Body(new ZodValidationPipe(updateTextProviderConfigInputSchema)) input: UpdateTextProviderConfigInput) {
    return this.configs.update(user.id, configId, input);
  }

  @Post(':configId/refresh-models')
  refreshModels(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string) {
    return this.configs.refreshModels(user.id, configId);
  }

  @Delete(':configId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string) {
    return this.configs.remove(user.id, configId);
  }
}
