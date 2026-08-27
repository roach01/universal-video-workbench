import { Module } from '@nestjs/common';
import { SystemSettingsController } from './system-settings.controller.js';

@Module({ controllers: [SystemSettingsController] })
export class SystemSettingsModule {}
