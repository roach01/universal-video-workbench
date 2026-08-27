import { createReadStream, createWriteStream, lstatSync, promises as fsPromises, realpathSync } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import type { AssetStorage } from './storage.driver.js';
import { signAssetToken, transferSecret } from './storage-signing.js';

/**
 * Disk-backed asset storage. Files live under `{STORAGE_LOCAL_ROOT}/{key}` and
 * browser transfers use signed token URLs pointing back at this API process,
 * so API and Worker must share the same filesystem when this driver is active.
 */
@Injectable()
export class LocalStorageService implements AssetStorage {
  private cachedRootRealpath?: string;

  constructor(private readonly config: ConfigService<Environment, true>) {}

  assertConfigured(): void {
    if (!this.config.getOrThrow('STORAGE_LOCAL_ROOT')) {
      throw new DomainError('LOCAL_STORAGE_NOT_CONFIGURED', '本地存储尚未配置根目录', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async createUploadUrl(key: string): Promise<string> {
    this.assertConfigured();
    const assetId = this.assetIdForKey(key);
    const token = signAssetToken(this.tokenSecret(), 'upload', assetId, this.config.getOrThrow('R2_UPLOAD_URL_TTL_SECONDS'));
    return `${this.publicOrigin()}/api/v1/assets/${assetId}/content?token=${token}`;
  }

  async createReadUrl(key: string, provider = false, downloadName?: string): Promise<string> {
    this.assertConfigured();
    const assetId = this.assetIdForKey(key);
    const ttlKey = provider ? 'R2_PROVIDER_URL_TTL_SECONDS' : 'R2_READ_URL_TTL_SECONDS';
    const token = signAssetToken(this.tokenSecret(), 'read', assetId, this.config.getOrThrow(ttlKey));
    return `${this.publicOrigin()}/api/v1/assets/${assetId}/file?token=${token}${downloadName ? '&download=1' : ''}`;
  }

  async head(key: string): Promise<{ size: number; mimeType: string | undefined; etag: string | undefined }> {
    this.assertConfigured();
    const target = this.filePathFor(key);
    try {
      const stats = await fsPromises.stat(target);
      return { size: stats.size, mimeType: undefined, etag: undefined };
    } catch (error) {
      if (error instanceof DomainError) throw error;
      throw new DomainError('ASSET_NOT_FOUND', '素材文件不存在于本地存储', HttpStatus.NOT_FOUND);
    }
  }

  async readPrefix(key: string, maxBytes = 4_100): Promise<Uint8Array> {
    this.assertConfigured();
    const handle = await fsPromises.open(this.filePathFor(key), 'r');
    try {
      const buffer = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buffer, 0, maxBytes, 0);
      if (!bytesRead) throw new DomainError('ASSET_EMPTY', '素材内容为空');
      return new Uint8Array(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  }

  async put(key: string, body: Uint8Array, _mimeType: string): Promise<{ etag: string | undefined }> {
    this.assertConfigured();
    const target = this.filePathFor(key);
    await fsPromises.mkdir(path.dirname(target), { recursive: true });
    await fsPromises.writeFile(target, body);
    return { etag: undefined };
  }

  async putFile(key: string, filePath: string, size: number, _mimeType: string): Promise<{ etag: string | undefined }> {
    void size;
    this.assertConfigured();
    const target = this.filePathFor(key);
    await fsPromises.mkdir(path.dirname(target), { recursive: true });
    const temporaryPath = `${target}.tmp-${Math.random().toString(36).slice(2)}`;
    try {
      await pipeline(createReadStream(filePath), createWriteStream(temporaryPath, { flags: 'wx' }));
      await fsPromises.rename(temporaryPath, target);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true });
      throw error;
    }
    return { etag: undefined };
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    this.assertConfigured();
    const temporaryPath = `${filePath}.part-${Math.random().toString(36).slice(2)}`;
    try {
      await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
      await pipeline(createReadStream(this.filePathFor(key)), createWriteStream(temporaryPath, { flags: 'wx' }));
      await fsPromises.rename(temporaryPath, filePath);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true });
      if (error instanceof DomainError) throw error;
      throw new DomainError('ASSET_DOWNLOAD_FAILED', '素材从本地存储读取失败', HttpStatus.BAD_GATEWAY);
    }
  }

  async delete(key: string): Promise<void> {
    this.assertConfigured();
    await fsPromises.rm(this.filePathFor(key), { force: true });
  }

  /** Resolves a canonical storage key to an absolute path inside the root, refusing traversal and links. */
  filePathFor(key: string): string {
    const root = this.rootRealpath();
    const target = path.resolve(root, key);
    const normalizedRoot = this.normalizeForComparison(root);
    const normalizedTarget = this.normalizeForComparison(target);
    if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(`${normalizedRoot}${path.sep}`)) {
      throw new DomainError('STORAGE_PATH_INVALID', '存储路径不合法', HttpStatus.BAD_REQUEST);
    }
    this.assertNoLinkComponents(root, target);
    return target;
  }

  private rootRealpath(): string {
    if (this.cachedRootRealpath) return this.cachedRootRealpath;
    const configuredRoot = path.resolve(this.config.getOrThrow('STORAGE_LOCAL_ROOT'));
    try {
      this.cachedRootRealpath = realpathSync.native(configuredRoot);
    } catch (error) {
      if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 'ENOENT') throw error;
      this.cachedRootRealpath = configuredRoot;
    }
    return this.cachedRootRealpath;
  }

  private normalizeForComparison(value: string): string {
    const normalized = path.normalize(value);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  }

  private assertNoLinkComponents(root: string, target: string): void {
    let current = root;
    try {
      if (lstatSync(current).isSymbolicLink()) {
        throw new DomainError('STORAGE_PATH_INVALID', '存储路径不能包含符号链接或 junction', HttpStatus.BAD_REQUEST);
      }
    } catch (error) {
      if (error instanceof DomainError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error && error.code !== 'ENOENT') throw error;
    }
    const relative = path.relative(root, target);
    for (const component of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, component);
      try {
        if (lstatSync(current).isSymbolicLink()) {
          throw new DomainError('STORAGE_PATH_INVALID', '存储路径不能包含符号链接或 junction', HttpStatus.BAD_REQUEST);
        }
      } catch (error) {
        if (error instanceof DomainError) throw error;
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') break;
        throw error;
      }
    }
  }

  private assetIdForKey(key: string): string {
    const assetId = key.split('/').at(-1);
    if (!assetId) throw new DomainError('STORAGE_PATH_INVALID', '存储路径缺少素材 ID', HttpStatus.BAD_REQUEST);
    return assetId;
  }

  private tokenSecret(): string {
    return transferSecret(this.config);
  }

  private publicOrigin(): string {
    return this.config.getOrThrow('ASSET_LOCAL_URL_ORIGIN').replace(/\/+$/, '');
  }
}
