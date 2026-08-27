import { HttpStatus, Injectable } from '@nestjs/common';
import { DomainError } from '../common/domain-error.js';
import { ServerConfigService } from '../server-config/server-config.service.js';
import { LocalStorageService } from './local-storage.service.js';
import { R2StorageService } from './r2-storage.service.js';

@Injectable()
export class AssetStorageService {
  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly local: LocalStorageService,
    private readonly r2: R2StorageService,
  ) {}

  assertConfigured(): void { this.adapter(); }
  keyPrefix(): string {
    const storage = this.serverConfig.requireConfig().storage;
    return storage.kind === 'r2' ? storage.keyPrefix : this.local.keyPrefix();
  }
  createUploadUrl(key: string, mimeType: string, size: number) { return this.adapter().createUploadUrl(key, mimeType, size); }
  createReadUrl(key: string, provider = false, downloadName?: string) { return this.adapter().createReadUrl(key, provider, downloadName); }
  head(key: string) { return this.adapter().head(key); }
  readPrefix(key: string, maxBytes?: number) { return this.adapter().readPrefix(key, maxBytes); }
  async createProviderReference(key: string, mimeType: string): Promise<string> {
    const storage = this.serverConfig.requireConfig().storage;
    if (storage.kind === 'r2') return this.r2.createReadUrl(key, true);
    const body = await this.local.read(key);
    return `data:${mimeType};base64,${Buffer.from(body).toString('base64')}`;
  }
  put(key: string, body: Uint8Array, mimeType: string) { return this.adapter().put(key, body, mimeType); }
  putFile(key: string, filePath: string, size: number, mimeType: string) { return this.adapter().putFile(key, filePath, size, mimeType); }
  downloadToFile(key: string, filePath: string) { return this.adapter().downloadToFile(key, filePath); }
  delete(key: string) { return this.adapter().delete(key); }

  private adapter(): R2StorageService | LocalStorageService {
    const config = this.serverConfig.getConfig();
    if (!config) throw new DomainError('SETUP_REQUIRED', '服务器尚未完成初始化', HttpStatus.SERVICE_UNAVAILABLE);
    return config.storage.kind === 'r2' ? this.r2 : this.local;
  }
}
