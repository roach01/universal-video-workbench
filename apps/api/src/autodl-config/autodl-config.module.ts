import { Module } from '@nestjs/common';
import { ProvidersModule } from '../providers/providers.module.js';
import { AutoDlConfigController } from './autodl-config.controller.js';
import { AutoDlConfigService } from './autodl-config.service.js';

@Module({
  imports: [ProvidersModule],
  controllers: [AutoDlConfigController],
  providers: [AutoDlConfigService],
  exports: [AutoDlConfigService],
})
export class AutoDlConfigModule {}
