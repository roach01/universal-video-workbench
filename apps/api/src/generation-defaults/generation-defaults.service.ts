import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { generationDefaultsSchema, normalizeApiMartImageConfig, type GenerationDefaults, type UpdateGenerationDefaultsInput } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { ImageProviderConfigsService } from '../image-provider-configs/image-provider-configs.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyDefaults = (): GenerationDefaults => ({ text: null, image: null, video: null });

function jsonStringArray(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

@Injectable()
export class GenerationDefaultsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly imageProviders: ImageProviderConfigsService,
  ) {}

  async get(userId: string): Promise<GenerationDefaults> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { generationDefaults: true } });
    if (!user) throw new DomainError('USER_NOT_FOUND', '用户不存在', HttpStatus.NOT_FOUND);
    const parsed = generationDefaultsSchema.safeParse(user.generationDefaults);
    if (!parsed.success) return emptyDefaults();
    const defaults = await this.normalizeImageDefault(parsed.data);
    const text = defaults.text && await this.hasTextSelection(userId, defaults.text.textProviderConfigId, defaults.text.textModelId)
      ? defaults.text
      : null;
    const image = defaults.image && await this.hasImageSelection(defaults.image.imageProviderConfigId, defaults.image.imageModelId)
      ? defaults.image
      : null;
    let video = defaults.video;
    if (video?.provider === 'comfyui' && !(await this.hasComfyUiConfig(userId, video.comfyUiConfigId))) video = null;
    if (video?.provider === 'autodl' && !(await this.hasAutoDlConfig(userId))) video = null;
    return { text, image, video };
  }

  async update(userId: string, input: UpdateGenerationDefaultsInput): Promise<GenerationDefaults> {
    input = await this.normalizeImageDefault(input);
    if (input.text && !(await this.hasTextSelection(userId, input.text.textProviderConfigId, input.text.textModelId))) {
      throw new DomainError('DEFAULT_TEXT_MODEL_UNAVAILABLE', '默认生文服务或模型不可用', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.image && !(await this.hasImageSelection(input.image.imageProviderConfigId, input.image.imageModelId))) {
      throw new DomainError('DEFAULT_IMAGE_MODEL_UNAVAILABLE', '默认生图服务或模型不可用', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.video?.provider === 'comfyui' && !(await this.hasComfyUiConfig(userId, input.video.comfyUiConfigId))) {
      throw new DomainError('DEFAULT_VIDEO_CONFIG_UNAVAILABLE', '默认 ComfyUI 配置不可用', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.video?.provider === 'autodl' && !(await this.hasAutoDlConfig(userId))) {
      throw new DomainError('DEFAULT_VIDEO_CONFIG_UNAVAILABLE', 'AutoDL 尚未配置或已停用', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { generationDefaults: input as Prisma.InputJsonValue },
    });
    return input;
  }

  private async hasTextSelection(userId: string, configId: string, modelId: string): Promise<boolean> {
    const config = await this.prisma.textProviderConfig.findFirst({
      where: { id: configId, userId },
      select: { discoveredModels: true, manualModels: true },
    });
    return Boolean(config && [...jsonStringArray(config.discoveredModels), ...jsonStringArray(config.manualModels)].includes(modelId));
  }

  private async hasImageSelection(configId: string, modelId: string): Promise<boolean> {
    const config = (await this.imageProviders.list()).find((item) => item.id === configId && item.enabled);
    return Boolean(config?.models.includes(modelId));
  }

  private async normalizeImageDefault(input: GenerationDefaults): Promise<GenerationDefaults> {
    if (!input.image) return input;
    const config = (await this.imageProviders.list()).find(item => item.id === input.image!.imageProviderConfigId);
    return config?.protocol === 'apimart-async'
      ? generationDefaultsSchema.parse({ ...input, image: normalizeApiMartImageConfig(input.image) })
      : input;
  }

  private async hasComfyUiConfig(userId: string, configId: string): Promise<boolean> {
    return Boolean(await this.prisma.comfyUiConfig.findFirst({ where: { id: configId, userId }, select: { id: true } }));
  }

  private async hasAutoDlConfig(userId: string): Promise<boolean> {
    return Boolean(await this.prisma.autoDlConfig.findFirst({ where: { userId, enabled: true }, select: { id: true } }));
  }
}
