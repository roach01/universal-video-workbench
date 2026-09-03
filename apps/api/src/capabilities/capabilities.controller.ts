import { Controller, Get, UseGuards } from '@nestjs/common';
import { AUTO_DL_MODEL_CAPABILITIES } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { AutoDlConfigService } from '../autodl-config/autodl-config.service.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ImageProviderConfigsService } from '../image-provider-configs/image-provider-configs.service.js';

@Controller('capabilities')
@UseGuards(JwtAuthGuard)
export class CapabilitiesController {
  constructor(private readonly imageProviders: ImageProviderConfigsService, private readonly autoDl: AutoDlConfigService) {}

  @Get()
  async getCapabilities(@CurrentUser() user: AuthenticatedUser) {
    const configured = (await this.imageProviders.list()).filter((provider) => provider.enabled);
    const autoDlConfig = await this.autoDl.get(user.id);
    const models = [...new Set(configured.flatMap((provider) => provider.models))];
    return {
      image: { model: models[0] ?? null, models, maxReferenceImages: 16 as const, enabled: models.length > 0 },
      video: {
        comfyui: { enabled: true, reason: null },
        autodl: {
          enabled: Boolean(autoDlConfig?.enabled),
          reason: autoDlConfig?.enabled ? null : '请先在系统设置中配置并启用 AutoDL Token。',
          models: Object.keys(AUTO_DL_MODEL_CAPABILITIES),
        },
        libtv: { enabled: false as const, reason: 'LibTV 暂时只允许配置，尚未开放运行。', models: ['seedance-2.5', 'wan-3.0'] as const },
      },
    };
  }
}
