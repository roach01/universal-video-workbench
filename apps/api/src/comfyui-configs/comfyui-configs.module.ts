import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ComfyUiConfigsController } from './comfyui-configs.controller.js';
import { ComfyUiConfigsService } from './comfyui-configs.service.js';

@Module({ imports: [AuthModule], controllers: [ComfyUiConfigsController], providers: [ComfyUiConfigsService] })
export class ComfyUiConfigsModule {}
