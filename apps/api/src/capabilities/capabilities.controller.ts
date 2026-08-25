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
      video: { enabled: false as const, reason: '本期未配置视频生成 Provider；已上传视频仍可真实预览。' },
    };
  }
}
