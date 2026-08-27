import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  createTextProviderConfigInputSchema,
  updateTextProviderConfigInputSchema,
  type CreateTextProviderConfigInput,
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
