import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, UseGuards } from '@nestjs/common';
import {
  createImageProviderConfigInputSchema,
  testImageProviderConnectionInputSchema,
  updateImageProviderConfigInputSchema,
  type CreateImageProviderConfigInput,
  type TestImageProviderConnectionInput,
  type UpdateImageProviderConfigInput,
} from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { DomainError } from '../common/domain-error.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ImageProviderConfigsService } from './image-provider-configs.service.js';

@Controller('image-provider-configs')
@UseGuards(JwtAuthGuard)
export class ImageProviderConfigsController {
  constructor(private readonly configs: ImageProviderConfigsService) {}

  @Get()
  list() { return this.configs.list(); }

  @Post('test')
  test(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(testImageProviderConnectionInputSchema)) input: TestImageProviderConnectionInput) {
    this.assertAdmin(user);
    return this.configs.test(input);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createImageProviderConfigInputSchema)) input: CreateImageProviderConfigInput) {
    this.assertAdmin(user);
    return this.configs.create(input);
  }

  @Patch(':configId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string, @Body(new ZodValidationPipe(updateImageProviderConfigInputSchema)) input: UpdateImageProviderConfigInput) {
    this.assertAdmin(user);
    return this.configs.update(configId, input);
  }

  @Delete(':configId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('configId') configId: string) {
    this.assertAdmin(user);
    return this.configs.remove(configId);
  }

  private assertAdmin(user: AuthenticatedUser): void {
    if (user.role !== 'ADMIN') throw new DomainError('ADMIN_REQUIRED', '只有管理员可以修改服务器生图配置', HttpStatus.FORBIDDEN);
  }
}
