import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { createComfyUiConfigInputSchema, updateComfyUiConfigInputSchema, type CreateComfyUiConfigInput, type UpdateComfyUiConfigInput } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ComfyUiConfigsService } from './comfyui-configs.service.js';

@Controller('comfyui-configs')
@UseGuards(JwtAuthGuard)
export class ComfyUiConfigsController {
  constructor(private readonly configs: ComfyUiConfigsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.configs.list(user.id);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createComfyUiConfigInputSchema)) input: CreateComfyUiConfigInput) {
    return this.configs.create(user.id, input);
  }

  @Patch(':configId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string, @Body(new ZodValidationPipe(updateComfyUiConfigInputSchema)) input: UpdateComfyUiConfigInput) {
    return this.configs.update(user.id, configId, input);
  }

  @Delete(':configId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string) {
    return this.configs.remove(user.id, configId);
  }
}
