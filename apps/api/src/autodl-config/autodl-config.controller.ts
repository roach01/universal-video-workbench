import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Put, Post, UseGuards } from '@nestjs/common';
import {
  testAutoDlConnectionInputSchema,
  updateAutoDlConfigInputSchema,
  type TestAutoDlConnectionInput,
  type UpdateAutoDlConfigInput,
} from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AutoDlConfigService } from './autodl-config.service.js';

@Controller('autodl-config')
@UseGuards(JwtAuthGuard)
export class AutoDlConfigController {
  constructor(private readonly config: AutoDlConfigService) {}

  @Get()
  get(@CurrentUser() user: AuthenticatedUser) {
    return this.config.get(user.id);
  }

  @Put()
  update(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(updateAutoDlConfigInputSchema)) input: UpdateAutoDlConfigInput) {
    return this.config.update(user.id, input);
  }

  @Post('test')
  test(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(testAutoDlConnectionInputSchema)) input: TestAutoDlConnectionInput) {
    return this.config.test(user.id, input);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser) {
    return this.config.remove(user.id);
  }
}
