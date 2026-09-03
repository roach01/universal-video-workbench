import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AutoDlConfigModule } from '../autodl-config/autodl-config.module.js';
import { ImageProviderConfigsModule } from '../image-provider-configs/image-provider-configs.module.js';
import { CapabilitiesController } from './capabilities.controller.js';

@Module({ imports: [AuthModule, AutoDlConfigModule, ImageProviderConfigsModule], controllers: [CapabilitiesController] })
export class CapabilitiesModule {}
