import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileTypeFromBuffer } from 'file-type';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import type { ImageProviderConnection } from '../image-provider-configs/image-provider-configs.service.js';
import { ProviderSubmissionUncertainError } from './provider-errors.js';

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
  constructor(private readonly environment: ConfigService<Environment, true>) {}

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
      throw new DomainError('IMAGE_PROVIDER_SUBMISSION_REJECTED', `${connection.name} 拒绝了生图请求`, HttpStatus.BAD_GATEWAY, {
        status: response.status,
        response: (await response.text()).slice(0, 500),
      });
    }
    const parsed = responseSchema.safeParse(await response.json());
    if (!parsed.success) throw new ProviderSubmissionUncertainError(connection.name, { cause: parsed.error });
    const output = parsed.data.data[0]!;
    const body = output.b64_json
      ? new Uint8Array(Buffer.from(output.b64_json, 'base64'))
      : output.url ? await this.download(output.url) : null;
    if (!body?.byteLength) throw new DomainError('IMAGE_PROVIDER_RESULT_MISSING', `${connection.name} 未返回图片内容`, HttpStatus.BAD_GATEWAY);
    if (body.byteLength > this.environment.getOrThrow('ASSET_IMAGE_MAX_BYTES')) throw new DomainError('PROVIDER_RESULT_TOO_LARGE', 'Provider 返回图片超过大小限制');
    const detected = await fileTypeFromBuffer(body);
    if (!detected?.mime.startsWith('image/')) throw new DomainError('PROVIDER_RESULT_INVALID', 'Provider 返回内容不是有效图片');
    return { kind: 'complete', body, mimeType: detected.mime };
  }

  private async download(value: string): Promise<Uint8Array> {
    const url = new URL(value);
    if (url.protocol !== 'https:') throw new DomainError('IMAGE_PROVIDER_RESULT_URL_REJECTED', '生图服务返回了不安全的下载地址');
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new DomainError('IMAGE_PROVIDER_RESULT_DOWNLOAD_FAILED', '生图结果下载失败', HttpStatus.BAD_GATEWAY, { status: response.status });
    return new Uint8Array(await response.arrayBuffer());
  }

  private standardSize(aspectRatio: string): 'auto' | '1024x1024' | '1536x1024' | '1024x1536' {
    if (aspectRatio === 'auto') return 'auto';
    const [width = 1, height = 1] = aspectRatio.split(':').map(Number);
    if (width === height) return '1024x1024';
    return width > height ? '1536x1024' : '1024x1536';
  }
}
