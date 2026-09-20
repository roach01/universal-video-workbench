import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ImageProviderConfigsController } from './image-provider-configs.controller.js';
import { ImageProviderConfigsService } from './image-provider-configs.service.js';
import { ApiMartCompatibilityService } from './apimart-compatibility.service.js';

@Module({
  imports: [AuthModule],
  controllers: [ImageProviderConfigsController],
  providers: [ImageProviderConfigsService, ApiMartCompatibilityService],
  exports: [ImageProviderConfigsService],
})
export class ImageProviderConfigsModule {}
