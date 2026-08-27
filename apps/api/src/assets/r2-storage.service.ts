import { createReadStream, createWriteStream } from 'node:fs';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { create as createContentDisposition } from 'content-disposition';
import { DomainError } from '../common/domain-error.js';
import { externalHttpFailure, externalNetworkFailure } from '../common/external-request-error.js';
import type { Environment } from '../config/environment.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

@Injectable()
export class R2StorageService {
  private client: S3Client | null = null;
  private signature = '';

  constructor(
    private readonly config: ConfigService<Environment, true>,
    private readonly serverConfig: ServerConfigService,
  ) {}

  private clientForSettings(): S3Client {
    const settings = this.settings();
    const signature = JSON.stringify(settings);
    if (this.client && signature === this.signature) return this.client;
    this.client?.destroy();
    this.client = new S3Client({
      region: settings.region,
      endpoint: settings.endpoint,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: settings.accessKeyId,
        secretAccessKey: settings.secretAccessKey,
      },
    });
    this.signature = signature;
    return this.client;
  }

  assertConfigured(): void {
    this.settings();
  }

  async createUploadUrl(key: string, mimeType: string, size: number): Promise<string> {
    this.assertConfigured();
    return getSignedUrl(this.clientForSettings(), new PutObjectCommand({
      Bucket: this.settings().bucketName, Key: key, ContentType: mimeType, ContentLength: size,
    }), { expiresIn: this.config.getOrThrow('R2_UPLOAD_URL_TTL_SECONDS') });
  }

  async createReadUrl(key: string, provider = false, downloadName?: string): Promise<string> {
    this.assertConfigured();
    return getSignedUrl(this.clientForSettings(), new GetObjectCommand({
      Bucket: this.settings().bucketName,
      Key: key,
      ...(downloadName ? { ResponseContentDisposition: createContentDisposition(downloadName) } : {}),
    }), {
      expiresIn: this.config.getOrThrow(provider ? 'R2_PROVIDER_URL_TTL_SECONDS' : 'R2_READ_URL_TTL_SECONDS'),
    });
  }

  async head(key: string): Promise<{ size: number; mimeType: string | undefined; etag: string | undefined }> {
    this.assertConfigured();
    try {
      const result = await this.clientForSettings().send(new HeadObjectCommand({ Bucket: this.settings().bucketName, Key: key }));
      return { size: result.ContentLength ?? 0, mimeType: result.ContentType, etag: result.ETag?.replaceAll('"', '') };
    } catch (error) {
      throw this.requestFailure('读取对象信息', error);
    }
  }

  async readPrefix(key: string, maxBytes = 4_100): Promise<Uint8Array> {
    this.assertConfigured();
    try {
      const result = await this.clientForSettings().send(new GetObjectCommand({
        Bucket: this.settings().bucketName, Key: key, Range: `bytes=0-${maxBytes - 1}`,
      }));
      if (!result.Body) throw new DomainError('ASSET_EMPTY', '素材内容为空');
      return result.Body.transformToByteArray();
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw this.requestFailure('读取素材文件头', error);
    }
  }

  async put(key: string, body: Uint8Array, mimeType: string): Promise<{ etag: string | undefined }> {
    this.assertConfigured();
    try {
      const result = await this.clientForSettings().send(new PutObjectCommand({
        Bucket: this.settings().bucketName, Key: key, Body: body, ContentType: mimeType, ContentLength: body.byteLength,
      }));
      return { etag: result.ETag?.replaceAll('"', '') };
    } catch (error) {
      throw this.requestFailure('上传生成素材', error);
    }
  }

  async putFile(key: string, filePath: string, size: number, mimeType: string): Promise<{ etag: string | undefined }> {
    this.assertConfigured();
    try {
      const result = await this.clientForSettings().send(new PutObjectCommand({
        Bucket: this.settings().bucketName, Key: key, Body: createReadStream(filePath), ContentType: mimeType, ContentLength: size,
      }));
      return { etag: result.ETag?.replaceAll('"', '') };
    } catch (error) {
      throw this.requestFailure('上传生成素材', error);
    }
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    this.assertConfigured();
    try {
      const result = await this.clientForSettings().send(new GetObjectCommand({ Bucket: this.settings().bucketName, Key: key }));
      if (!result.Body || !('pipe' in result.Body)) throw new DomainError('ASSET_DOWNLOAD_FAILED', '素材无法从 R2 流式读取', HttpStatus.BAD_GATEWAY);
      await pipeline(result.Body as Readable, createWriteStream(filePath, { flags: 'wx' }));
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw this.requestFailure('下载素材', error, 'ASSET_DOWNLOAD_FAILED');
    }
  }

  async delete(key: string): Promise<void> {
    this.assertConfigured();
    try {
      await this.clientForSettings().send(new DeleteObjectCommand({ Bucket: this.settings().bucketName, Key: key }));
    } catch (error) {
      throw this.requestFailure('删除素材', error);
    }
  }

  private settings() {
    const storage = this.serverConfig.getConfig()?.storage;
    if (!storage || storage.kind !== 'r2') throw new DomainError('R2_NOT_CONFIGURED', 'Cloudflare R2 尚未配置', HttpStatus.SERVICE_UNAVAILABLE);
    return storage;
  }

  private requestFailure(action: string, error: unknown, code = 'R2_REQUEST_FAILED'): DomainError {
    const status = typeof error === 'object' && error !== null && '$metadata' in error
      ? (error.$metadata as { httpStatusCode?: unknown } | undefined)?.httpStatusCode
      : undefined;
    const message = typeof status === 'number'
      ? externalHttpFailure('Cloudflare R2', action, status, error)
      : externalNetworkFailure('Cloudflare R2', action, error);
    return new DomainError(code, message, HttpStatus.BAD_GATEWAY);
  }
}
