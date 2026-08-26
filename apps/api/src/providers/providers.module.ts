import { Module } from '@nestjs/common';
import { ApiMartService } from './apimart.service.js';
import { ComfyUiService } from './comfyui.service.js';
import { DeepSeekService } from './deepseek.service.js';

@Module({ providers: [ApiMartService, ComfyUiService, DeepSeekService], exports: [ApiMartService, ComfyUiService, DeepSeekService] })
export class ProvidersModule {}
