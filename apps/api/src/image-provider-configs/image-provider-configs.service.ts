import { HttpStatus, Injectable } from '@nestjs/common';
import { APIMART_IMAGE_MODEL, type ApiMartImageVersion, type CreateImageProviderConfigInput, type UpdateImageProviderConfigInput } from '@uvb/contracts';
import { nanoid } from 'nanoid';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import { ServerConfigService, type StoredImageProvider } from '../server-config/server-config.service.js';

export type ImageProviderConnection = Omit<StoredImageProvider, 'apiKey' | 'credential'> & {
  apiKey: string;
  model: string;
  imageVersion?: ApiMartImageVersion;
};

@Injectable()
export class ImageProviderConfigsService {
  constructor(private readonly serverConfig: ServerConfigService) {}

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
      models: input.protocol === 'apimart-async' ? [APIMART_IMAGE_MODEL] : this.uniqueModels(input.models),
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
      models: current.protocol === 'apimart-async' ? [APIMART_IMAGE_MODEL] : this.uniqueModels(input.models),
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
    const provider = input.protocol === 'apimart-async' ? 'APIMart' : 'OpenAI Images 兼容服务';
    let response: Response;
    try {
      response = await fetch(`${baseUrl}/models`, {
        headers: { Authorization: `Bearer ${input.apiKey}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new DomainError('IMAGE_PROVIDER_CONNECTION_FAILED', externalNetworkFailure(provider, '连接测试', error), HttpStatus.BAD_GATEWAY);
    }
    if (!response.ok) {
      const body = await response.text();
      throw new DomainError('IMAGE_PROVIDER_CONNECTION_FAILED', externalHttpFailure(provider, '连接测试', response.status, body), HttpStatus.BAD_GATEWAY, { status: response.status });
    }
    return { ok: true as const, message: input.protocol === 'apimart-async' ? 'APIMart 异步接口连接成功' : 'OpenAI Images 兼容接口连接成功' };
  }

  async resolve(configId?: string, modelId?: string): Promise<ImageProviderConnection> {
    const providers = (await this.current()).filter((provider) => provider.enabled);
    const selected = configId ? providers.find((provider) => provider.id === configId) : providers[0];
    if (selected) {
      if (selected.protocol === 'apimart-async') {
        return { ...selected, models: [APIMART_IMAGE_MODEL], apiKey: selected.credential ? this.serverConfig.decryptCredential(selected.credential) : selected.apiKey!, model: APIMART_IMAGE_MODEL,
          ...(modelId === 'gpt-image-2.5-sunburst' ? { imageVersion: 'sunburst' as const } : {}) };
      }
      const model = modelId ?? selected.models[0];
      if (!model || !selected.models.includes(model)) throw new DomainError('IMAGE_PROVIDER_MODEL_UNAVAILABLE', '生图模型不在当前配置的可用列表中', HttpStatus.UNPROCESSABLE_ENTITY);
      return { ...selected, apiKey: selected.credential ? this.serverConfig.decryptCredential(selected.credential) : selected.apiKey!, model };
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
      models: config.protocol === 'apimart-async' ? [APIMART_IMAGE_MODEL] : config.models,
      enabled: config.enabled,
    };
  }

  private keyHint(value: string): string {
    return `••••${value.slice(-4)}`;
  }
}
