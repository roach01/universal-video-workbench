import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ProvidersModule } from '../providers/providers.module.js';
import { TextProviderConfigsController } from './text-provider-configs.controller.js';
import { TextProviderConfigsService } from './text-provider-configs.service.js';

@Module({
  imports: [AuthModule, ProvidersModule],
  controllers: [TextProviderConfigsController],
  providers: [TextProviderConfigsService],
  exports: [TextProviderConfigsService],
})
export class TextProviderConfigsModule {}
