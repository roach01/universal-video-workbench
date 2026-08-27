import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { updateGenerationDefaultsInputSchema, type UpdateGenerationDefaultsInput } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { GenerationDefaultsService } from './generation-defaults.service.js';

@Controller('generation-defaults')
@UseGuards(JwtAuthGuard)
export class GenerationDefaultsController {
  constructor(private readonly defaults: GenerationDefaultsService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.defaults.get(user.id);
  }

  @Put()
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(updateGenerationDefaultsInputSchema)) input: UpdateGenerationDefaultsInput,
  ) {
    return this.defaults.update(user.id, input);
  }
}
