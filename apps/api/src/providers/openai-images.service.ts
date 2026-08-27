import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileTypeFromBuffer } from 'file-type';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import { matchesAnyHostPattern } from '../common/host-pattern.js';
import type { Environment } from '../config/environment.js';
import type { ImageProviderConnection } from '../image-provider-configs/image-provider-configs.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

const responseSchema = z.object({
  data: z.array(z.object({ url: z.string().url().optional(), b64_json: z.string().optional() })).min(1),
});

interface OpenAiImageInput {
  prompt: string;
  size: string;
  resolution: string;
  imageReferences?: string[];
}

@Injectable()
export class OpenAiImagesService {
  constructor(
    private readonly environment: ConfigService<Environment, true>,
    @Optional() private readonly serverConfig?: ServerConfigService,
  ) {}

  async generate(connection: ImageProviderConnection, input: OpenAiImageInput): Promise<{ kind: 'complete'; body: Uint8Array; mimeType: string }> {
    let response: Response;
    try {
      const editing = Boolean(input.imageReferences?.length);
      response = await fetch(`${connection.baseUrl}/images/${editing ? 'edits' : 'generations'}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${connection.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: connection.model,
          prompt: input.prompt,
          n: 1,
          size: this.standardSize(input.size),
          ...(input.imageReferences?.length ? { images: input.imageReferences.map((imageUrl) => ({ image_url: imageUrl })) } : {}),
        }),
        signal: AbortSignal.timeout(this.environment.getOrThrow('APIMART_JOB_TIMEOUT_MS')),
      });
    } catch (error) {
      throw new ProviderSubmissionUncertainError(connection.name, { cause: error });
    }
    if (!response.ok) {
      const body = await response.text();
      throw new DomainError('IMAGE_PROVIDER_SUBMISSION_REJECTED', externalHttpFailure(connection.name, '生图请求', response.status, body), HttpStatus.BAD_GATEWAY, { status: response.status });
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new ProviderSubmissionUncertainError(connection.name, { cause: parsed.error });
    const output = parsed.data.data[0]!;
    const body = output.b64_json
      ? new Uint8Array(Buffer.from(output.b64_json, 'base64'))
      : output.url ? await this.download(connection.name, output.url) : null;
    if (!body?.byteLength) throw new DomainError('IMAGE_PROVIDER_RESULT_MISSING', `${connection.name} 未返回图片内容`, HttpStatus.BAD_GATEWAY);
    if (body.byteLength > this.environment.getOrThrow('ASSET_IMAGE_MAX_BYTES')) throw new DomainError('PROVIDER_RESULT_TOO_LARGE', 'Provider 返回图片超过大小限制');
    const detected = await fileTypeFromBuffer(body);
    if (!detected?.mime.startsWith('image/')) throw new DomainError('PROVIDER_RESULT_INVALID', 'Provider 返回内容不是有效图片');
    return { kind: 'complete', body, mimeType: detected.mime };
  }

  private async download(provider: string, value: string): Promise<Uint8Array> {
    const url = new URL(value);
    if (url.protocol !== 'https:') throw new DomainError('IMAGE_PROVIDER_RESULT_URL_REJECTED', `${provider} 返回了非 HTTPS 下载地址。解决办法：修正 Provider 配置或让服务返回安全的 HTTPS 结果地址。`);
    if (this.serverConfig) {
      const hostname = url.hostname.toLowerCase();
      const policies = await this.serverConfig.getNetworkPolicies();
      if (!matchesAnyHostPattern(hostname, policies.providers.imageResultAllowedHosts)) {
        throw new DomainError('IMAGE_PROVIDER_RESULT_URL_REJECTED', `${provider} 返回的下载主机“${hostname}”不在允许列表。解决办法：确认地址可信后，由管理员在“系统设置 → 网络与安全 → 模型服务”中添加。`);
      }
    }
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    } catch (error) {
      throw new DomainError('IMAGE_PROVIDER_RESULT_DOWNLOAD_FAILED', externalNetworkFailure(provider, '下载生图结果', error), HttpStatus.BAD_GATEWAY);
    }
    if (!response.ok) throw new DomainError('IMAGE_PROVIDER_RESULT_DOWNLOAD_FAILED', externalHttpFailure(provider, '下载生图结果', response.status, await response.text()), HttpStatus.BAD_GATEWAY, { status: response.status });
    return new Uint8Array(await response.arrayBuffer());
  }

  private standardSize(aspectRatio: string): 'auto' | '1024x1024' | '1536x1024' | '1024x1536' {
    if (aspectRatio === 'auto') return 'auto';
    const [width = 1, height = 1] = aspectRatio.split(':').map(Number);
    if (width === height) return '1024x1024';
    return width > height ? '1536x1024' : '1024x1536';
  }
}
