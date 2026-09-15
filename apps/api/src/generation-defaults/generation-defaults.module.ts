import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ImageProviderConfigsModule } from '../image-provider-configs/image-provider-configs.module.js';
import { GenerationDefaultsController } from './generation-defaults.controller.js';
import { GenerationDefaultsService } from './generation-defaults.service.js';

@Module({
  imports: [AuthModule, ImageProviderConfigsModule],
  controllers: [GenerationDefaultsController],
  providers: [GenerationDefaultsService],
  exports: [GenerationDefaultsService],
})
export class GenerationDefaultsModule {}
