import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CreateImageProviderConfigInput, UpdateImageProviderConfigInput } from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { ServerConfigService, type StoredImageProvider } from '../server-config/server-config.service.js';

export type ImageProviderConnection = Omit<StoredImageProvider, 'apiKey' | 'credential'> & {
  apiKey: string;
  model: string;
};

@Injectable()
export class ImageProviderConfigsService {
  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly environment: ConfigService<Environment, true>,
  ) {}

  async list() {
    await this.serverConfig.load();
    return (this.serverConfig.getConfig()?.imageProviders ?? []).map((config) => this.toDto(config));
  }

  async create(input: CreateImageProviderConfigInput) {
    const providers = await this.current();
    this.assertUniqueName(providers, input.name);
    const provider: StoredImageProvider = {
      id: nanoid(24),
      name: input.name,
      protocol: input.protocol,
      baseUrl: this.normalizeBaseUrl(input.baseUrl),
      credential: this.serverConfig.encryptCredential(input.apiKey),
      apiKeyHint: this.keyHint(input.apiKey),
      models: this.uniqueModels(input.models),
      enabled: input.enabled,
    };
    await this.serverConfig.replaceImageProviders([...providers, provider]);
    return this.toDto(provider);
  }

  async update(configId: string, input: UpdateImageProviderConfigInput) {
    const providers = await this.current();
    const index = providers.findIndex((provider) => provider.id === configId);
    if (index < 0) throw new DomainError('IMAGE_PROVIDER_CONFIG_NOT_FOUND', '生图配置不存在', HttpStatus.NOT_FOUND);
    this.assertUniqueName(providers, input.name, configId);
    const current = providers[index]!;
    const updated: StoredImageProvider = {
      ...current,
      name: input.name,
      baseUrl: this.normalizeBaseUrl(input.baseUrl),
      credential: input.apiKey ? this.serverConfig.encryptCredential(input.apiKey) : current.credential,
      apiKey: input.apiKey ? undefined : current.apiKey,
      apiKeyHint: input.apiKey ? this.keyHint(input.apiKey) : current.apiKeyHint,
      models: this.uniqueModels(input.models),
      enabled: input.enabled,
    };
    const next = [...providers];
    next[index] = updated;
    await this.serverConfig.replaceImageProviders(next);
    return this.toDto(updated);
  }

  async remove(configId: string): Promise<void> {
    const providers = await this.current();
    const next = providers.filter((provider) => provider.id !== configId);
    if (next.length === providers.length) throw new DomainError('IMAGE_PROVIDER_CONFIG_NOT_FOUND', '生图配置不存在', HttpStatus.NOT_FOUND);
    await this.serverConfig.replaceImageProviders(next);
  }

  async test(input: Pick<CreateImageProviderConfigInput, 'protocol' | 'baseUrl' | 'apiKey'>) {
    const baseUrl = this.normalizeBaseUrl(input.baseUrl);
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${input.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new DomainError('IMAGE_PROVIDER_CONNECTION_FAILED', '无法连接生图服务', HttpStatus.BAD_GATEWAY, { reason: error instanceof Error ? error.message : '网络连接失败' });
    }
    if (!response.ok) {
      throw new DomainError('IMAGE_PROVIDER_CONNECTION_FAILED', '生图服务拒绝了连接测试', HttpStatus.BAD_GATEWAY, { status: response.status, response: (await response.text()).slice(0, 500) });
    }
    return { ok: true as const, message: input.protocol === 'apimart-async' ? 'APIMart 异步接口连接成功' : 'OpenAI Images 兼容接口连接成功' };
  }

  async resolve(configId?: string, modelId?: string): Promise<ImageProviderConnection> {
    const providers = (await this.current()).filter((provider) => provider.enabled);
    const selected = configId ? providers.find((provider) => provider.id === configId) : providers[0];
    if (selected) {
      const model = modelId ?? selected.models[0];
      if (!model || !selected.models.includes(model)) throw new DomainError('IMAGE_PROVIDER_MODEL_UNAVAILABLE', '生图模型不在当前配置的可用列表中', HttpStatus.UNPROCESSABLE_ENTITY);
      return { ...selected, apiKey: selected.credential ? this.serverConfig.decryptCredential(selected.credential) : selected.apiKey!, model };
    }
    const legacyKey = this.environment.getOrThrow('APIMART_API_KEY');
    if (!configId && legacyKey) {
      return {
        id: 'legacy-apimart',
        name: 'APIMart',
        protocol: 'apimart-async',
        baseUrl: this.environment.getOrThrow('APIMART_BASE_URL').replace(/\/$/, ''),
        apiKey: legacyKey,
        models: [this.environment.getOrThrow('APIMART_MODEL')],
        enabled: true,
        model: this.environment.getOrThrow('APIMART_MODEL'),
      };
    }
    throw new DomainError('IMAGE_PROVIDER_NOT_CONFIGURED', configId ? '选中的生图配置不存在或已停用' : '尚未配置可用的生图服务', HttpStatus.SERVICE_UNAVAILABLE);
  }

  private async current(): Promise<StoredImageProvider[]> {
    await this.serverConfig.load();
    return this.serverConfig.requireConfig().imageProviders;
  }

  private normalizeBaseUrl(value: string): string {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new DomainError('IMAGE_PROVIDER_URL_INVALID', '生图服务只支持 HTTP(S) 地址');
    if (url.pathname === '/') url.pathname = '';
    return url.toString().replace(/\/$/, '');
  }

  private uniqueModels(models: string[]): string[] {
    return [...new Set(models.map((model) => model.trim()).filter(Boolean))];
  }

  private assertUniqueName(providers: StoredImageProvider[], name: string, exceptId?: string): void {
    if (providers.some((provider) => provider.id !== exceptId && provider.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
      throw new DomainError('IMAGE_PROVIDER_CONFIG_EXISTS', '已存在同名生图配置', HttpStatus.CONFLICT);
    }
  }

  private toDto(config: StoredImageProvider) {
    return {
      id: config.id,
      name: config.name,
      protocol: config.protocol,
      baseUrl: config.baseUrl,
      apiKeyHint: config.apiKeyHint ?? this.keyHint(config.apiKey ?? ''),
      models: config.models,
      enabled: config.enabled,
    };
  }

  private keyHint(value: string): string {
    return `••••${value.slice(-4)}`;
  }
}
