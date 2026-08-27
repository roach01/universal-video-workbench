import { createReadStream, createWriteStream, promises as fsPromises } from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { create as createContentDisposition } from 'content-disposition';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import type { AssetStorage } from './storage.driver.js';

@Injectable()
export class R2StorageService implements AssetStorage {
  private readonly client: S3Client;

  constructor(private readonly config: ConfigService<Environment, true>) {
    this.client = new S3Client({
      region: config.getOrThrow('R2_REGION'),
      endpoint: config.getOrThrow('R2_ENDPOINT') || 'https://invalid.r2.local',
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.getOrThrow('R2_ACCESS_KEY_ID') || 'not-configured',
        secretAccessKey: config.getOrThrow('R2_SECRET_ACCESS_KEY') || 'not-configured',
      },
    });
  }

  assertConfigured(): void {
    for (const key of ['R2_ENDPOINT', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET_NAME'] as const) {
      if (!this.config.getOrThrow(key)) throw new DomainError('R2_NOT_CONFIGURED', 'Cloudflare R2 尚未配置', HttpStatus.SERVICE_UNAVAILABLE, { missing: key });
    }
  }

  async createUploadUrl(key: string, mimeType: string, size: number): Promise<string> {
    this.assertConfigured();
    return getSignedUrl(this.client, new PutObjectCommand({
      Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key, ContentType: mimeType, ContentLength: size,
    }), { expiresIn: this.config.getOrThrow('R2_UPLOAD_URL_TTL_SECONDS') });
  }

  async createReadUrl(key: string, provider = false, downloadName?: string): Promise<string> {
    this.assertConfigured();
    return getSignedUrl(this.client, new GetObjectCommand({
      Bucket: this.config.getOrThrow('R2_BUCKET_NAME'),
      Key: key,
      ...(downloadName ? { ResponseContentDisposition: createContentDisposition(downloadName) } : {}),
    }), {
      expiresIn: this.config.getOrThrow(provider ? 'R2_PROVIDER_URL_TTL_SECONDS' : 'R2_READ_URL_TTL_SECONDS'),
    });
  }

  async head(key: string): Promise<{ size: number; mimeType: string | undefined; etag: string | undefined }> {
    this.assertConfigured();
    const result = await this.client.send(new HeadObjectCommand({ Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key }));
    return { size: result.ContentLength ?? 0, mimeType: result.ContentType, etag: result.ETag?.replaceAll('"', '') };
  }

  async readPrefix(key: string, maxBytes = 4_100): Promise<Uint8Array> {
    this.assertConfigured();
    const result = await this.client.send(new GetObjectCommand({
      Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key, Range: `bytes=0-${maxBytes - 1}`,
    }));
    if (!result.Body) throw new DomainError('ASSET_EMPTY', '素材内容为空');
    return result.Body.transformToByteArray();
  }

  async put(key: string, body: Uint8Array, mimeType: string): Promise<{ etag: string | undefined }> {
    this.assertConfigured();
    const result = await this.client.send(new PutObjectCommand({
      Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key, Body: body, ContentType: mimeType, ContentLength: body.byteLength,
    }));
    return { etag: result.ETag?.replaceAll('"', '') };
  }

  async putFile(key: string, filePath: string, size: number, mimeType: string): Promise<{ etag: string | undefined }> {
    this.assertConfigured();
    const result = await this.client.send(new PutObjectCommand({
      Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key, Body: createReadStream(filePath), ContentType: mimeType, ContentLength: size,
    }));
    return { etag: result.ETag?.replaceAll('"', '') };
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    this.assertConfigured();
    const temporaryPath = `${filePath}.part-${Math.random().toString(36).slice(2)}`;
    try {
      await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
      const result = await this.client.send(new GetObjectCommand({ Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key }));
      if (!result.Body || !('pipe' in result.Body)) throw new DomainError('ASSET_DOWNLOAD_FAILED', '素材无法从 R2 流式读取', HttpStatus.BAD_GATEWAY);
      await pipeline(result.Body as Readable, createWriteStream(temporaryPath, { flags: 'wx' }));
      await fsPromises.rename(temporaryPath, filePath);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true });
      if (error instanceof DomainError) throw error;
      throw new DomainError('ASSET_DOWNLOAD_FAILED', '素材从 R2 下载失败', HttpStatus.BAD_GATEWAY);
    }
  }

  async delete(key: string): Promise<void> {
    this.assertConfigured();
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.getOrThrow('R2_BUCKET_NAME'), Key: key }));
  }
}
