import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { optimizeVideoPromptInputSchema, type OptimizeVideoPromptInput } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { PromptOptimizationsService } from './prompt-optimizations.service.js';

@Controller('prompt-optimizations')
@UseGuards(JwtAuthGuard)
export class PromptOptimizationsController {
  constructor(private readonly optimizations: PromptOptimizationsService) {}

  @Post('video')
  optimizeVideo(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(optimizeVideoPromptInputSchema)) input: OptimizeVideoPromptInput) {
    return this.optimizations.optimizeVideoPrompt(user.id, input);
  }
}
