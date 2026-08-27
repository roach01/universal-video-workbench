import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import type { Environment } from '../config/environment.js';
import { ImageProviderConfigsService } from '../image-provider-configs/image-provider-configs.service.js';

@Controller('capabilities')
@UseGuards(JwtAuthGuard)
export class CapabilitiesController {
  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly imageProviders: ImageProviderConfigsService,
  ) {}

  @Get()
  async getCapabilities() {
    const configured = (await this.imageProviders.list()).filter((provider) => provider.enabled);
    const legacyModel = this.config.getOrThrow('APIMART_API_KEY') ? this.config.getOrThrow('APIMART_MODEL') : null;
    const models = [...new Set([...configured.flatMap((provider) => provider.models), ...(legacyModel ? [legacyModel] : [])])];
    return {
      image: { model: models[0] ?? null, models, maxReferenceImages: 16 as const, enabled: models.length > 0 },
      video: {
        comfyui: { enabled: true, reason: null },
        libtv: { enabled: false as const, reason: 'LibTV 暂时只允许配置，尚未开放运行。', models: ['seedance-2.5', 'wan-3.0'] as const },
      },
    };
  }
}
