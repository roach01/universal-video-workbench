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
    const driver = this.config.getOrThrow('ASSET_STORAGE_DRIVER');
    const apiMartConfigured = Boolean(this.config.getOrThrow('APIMART_API_KEY'));
    return {
      textModels: this.config.getOrThrow('DEEPSEEK_MODELS'),
      storage: { driver },
      image: {
        model: 'gpt-image-2' as const,
        maxReferenceImages: 16 as const,
        enabled: driver !== 'local' && apiMartConfigured,
        reason: driver === 'local'
          ? '本地素材无法被外部 Provider 抓取，请切回 R2 或不挂参考图。'
          : apiMartConfigured ? null : 'APIMart 尚未配置。',
      },
      video: {
        comfyui: { enabled: true, reason: null },
        libtv: { enabled: false as const, reason: 'LibTV 暂时只允许配置，尚未开放运行。', models: ['seedance-2.5', 'wan-3.0'] as const },
      },
    };
  }
}
