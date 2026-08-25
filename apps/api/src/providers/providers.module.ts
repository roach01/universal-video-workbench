import { Module } from '@nestjs/common';
import { ApiMartService } from './apimart.service.js';
import { DeepSeekService } from './deepseek.service.js';

@Module({ providers: [ApiMartService, DeepSeekService], exports: [ApiMartService, DeepSeekService] })
export class ProvidersModule {}
