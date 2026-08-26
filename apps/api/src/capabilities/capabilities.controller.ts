import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import type { Environment } from '../config/environment.js';

@Controller('capabilities')
@UseGuards(JwtAuthGuard)
export class CapabilitiesController {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  @Get()
  getCapabilities() {
    return {
      textModels: this.config.getOrThrow('DEEPSEEK_MODELS'),
      image: { model: 'gpt-image-2' as const, maxReferenceImages: 16 as const, enabled: Boolean(this.config.getOrThrow('APIMART_API_KEY')) },
      video: {
        comfyui: { enabled: true, reason: null },
        libtv: { enabled: false as const, reason: 'LibTV 暂时只允许配置，尚未开放运行。', models: ['seedance-2.5', 'wan-3.0'] as const },
      },
    };
  }
}
