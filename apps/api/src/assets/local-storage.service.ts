import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { create as createContentDisposition } from 'content-disposition';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { ServerConfigService } from '../server-config/server-config.service.js';

const tokenPayloadSchema = z.object({
  operation: z.enum(['upload', 'read']),
  key: z.string().min(1).max(512),
  expiresAt: z.number().int().positive(),
  mimeType: z.string().max(127).optional(),
  size: z.number().int().nonnegative().optional(),
  downloadName: z.string().max(255).optional(),
});
type TokenPayload = z.infer<typeof tokenPayloadSchema>;
const metadataSchema = z.object({ mimeType: z.string(), size: z.number().int().nonnegative(), etag: z.string() });

@Injectable()
export class LocalStorageService {
  private readonly signingKey: string;

  constructor(
    private readonly serverConfig: ServerConfigService,
    private readonly environment: ConfigService<Environment, true>,
  ) {
    this.signingKey = environment.getOrThrow('JWT_ACCESS_SECRET');
  }

  keyPrefix(): string { return 'users'; }

  async createUploadUrl(key: string, mimeType: string, size: number): Promise<string> {
    const token = this.sign({ operation: 'upload', key, mimeType, size, expiresAt: Date.now() + this.environment.getOrThrow('R2_UPLOAD_URL_TTL_SECONDS') * 1_000 });
    return `/api/v1/storage/local/${token}`;
  }

  async createReadUrl(key: string, provider = false, downloadName?: string): Promise<string> {
    const ttl = this.environment.getOrThrow(provider ? 'R2_PROVIDER_URL_TTL_SECONDS' : 'R2_READ_URL_TTL_SECONDS');
    const token = this.sign({ operation: 'read', key, expiresAt: Date.now() + ttl * 1_000, ...(downloadName ? { downloadName } : {}) });
    return `/api/v1/storage/local/${token}`;
  }

  async acceptUpload(token: string, request: Request): Promise<string> {
    const payload = this.verify(token, 'upload');
    const destination = this.resolveKey(payload.key);
    const temporary = `${destination}.${process.pid}.upload`;
    await mkdir(path.dirname(destination), { recursive: true });
    let bytes = 0;
    const hash = createHash('sha256');
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    try {
      await pipeline(request, counter, createWriteStream(temporary, { flags: 'wx' }));
      if (payload.size !== undefined && bytes !== payload.size) throw new DomainError('ASSET_SIZE_MISMATCH', '上传文件大小与声明不一致');
      const etag = hash.digest('hex');
      await rename(temporary, destination);
      await this.writeMetadata(payload.key, { mimeType: payload.mimeType || 'application/octet-stream', size: bytes, etag });
      return etag;
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async serve(token: string, request: Request, response: Response, headOnly = false): Promise<void> {
    const payload = this.verify(token, 'read');
    const filePath = this.resolveKey(payload.key);
    const metadata = await this.readMetadata(payload.key);
    const size = (await stat(filePath)).size;
    const range = this.parseRange(request.headers.range, size);
    response.setHeader('Accept-Ranges', 'bytes');
    response.setHeader('Content-Type', metadata.mimeType);
    response.setHeader('ETag', `"${metadata.etag}"`);
    if (payload.downloadName) response.setHeader('Content-Disposition', createContentDisposition(payload.downloadName));
    if (range) {
      response.status(HttpStatus.PARTIAL_CONTENT);
      response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
      response.setHeader('Content-Length', String(range.end - range.start + 1));
    } else {
      response.setHeader('Content-Length', String(size));
    }
    if (headOnly) { response.end(); return; }
    await pipeline(createReadStream(filePath, range ?? undefined), response);
  }

  async head(key: string) {
    const metadata = await this.readMetadata(key);
    const size = (await stat(this.resolveKey(key))).size;
    return { size, mimeType: metadata.mimeType, etag: metadata.etag };
  }

  async readPrefix(key: string, maxBytes = 4_100): Promise<Uint8Array> {
    const handle = await readFile(this.resolveKey(key));
    return handle.subarray(0, maxBytes);
  }

  async read(key: string): Promise<Uint8Array> {
    return readFile(this.resolveKey(key));
  }

  async put(key: string, body: Uint8Array, mimeType: string): Promise<{ etag: string }> {
    const destination = this.resolveKey(key);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, body, { flag: 'wx' });
    const etag = createHash('sha256').update(body).digest('hex');
    await this.writeMetadata(key, { mimeType, size: body.byteLength, etag });
    return { etag };
  }

  async putFile(key: string, filePath: string, size: number, mimeType: string): Promise<{ etag: string }> {
    const destination = this.resolveKey(key);
    await mkdir(path.dirname(destination), { recursive: true });
    const hash = createHash('sha256');
    const hasher = new Transform({ transform(chunk: Buffer, _encoding, callback) { hash.update(chunk); callback(null, chunk); } });
    await pipeline(createReadStream(filePath), hasher, createWriteStream(destination, { flags: 'wx' }));
    const etag = hash.digest('hex');
    await this.writeMetadata(key, { mimeType, size, etag });
    return { etag };
  }

  async downloadToFile(key: string, filePath: string): Promise<void> {
    await pipeline(createReadStream(this.resolveKey(key)), createWriteStream(filePath, { flags: 'wx' }));
  }

  async delete(key: string): Promise<void> {
    await Promise.all([rm(this.resolveKey(key), { force: true }), rm(this.metadataPath(key), { force: true })]);
  }

  private sign(payload: TokenPayload): string {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${body}.${createHmac('sha256', this.signingKey).update(body).digest('base64url')}`;
  }

  private verify(token: string, operation: TokenPayload['operation']): TokenPayload {
    const [body, signature] = token.split('.');
    if (!body || !signature) throw new DomainError('STORAGE_TOKEN_INVALID', '素材访问地址无效', HttpStatus.UNAUTHORIZED);
    const actual = Buffer.from(signature, 'base64url');
    const expected = createHmac('sha256', this.signingKey).update(body).digest();
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new DomainError('STORAGE_TOKEN_INVALID', '素材访问地址无效', HttpStatus.UNAUTHORIZED);
    let parsed: unknown;
    try { parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { throw new DomainError('STORAGE_TOKEN_INVALID', '素材访问地址无效', HttpStatus.UNAUTHORIZED); }
    const payload = tokenPayloadSchema.parse(parsed);
    if (payload.operation !== operation || payload.expiresAt <= Date.now()) throw new DomainError('STORAGE_TOKEN_EXPIRED', '素材访问地址已过期', HttpStatus.UNAUTHORIZED);
    return payload;
  }

  private resolveKey(key: string): string {
    const normalized = key.replaceAll('\\', '/').replace(/^\/+/, '');
    const resolved = path.resolve(this.serverConfig.assetsDirectory, normalized);
    const root = `${path.resolve(this.serverConfig.assetsDirectory)}${path.sep}`;
    if (!resolved.startsWith(root)) throw new DomainError('STORAGE_KEY_INVALID', '素材存储路径无效');
    return resolved;
  }

  private metadataPath(key: string): string { return `${this.resolveKey(key)}.metadata.json`; }
  private async writeMetadata(key: string, metadata: z.infer<typeof metadataSchema>): Promise<void> { await writeFile(this.metadataPath(key), JSON.stringify(metadata), 'utf8'); }
  private async readMetadata(key: string) { return metadataSchema.parse(JSON.parse(await readFile(this.metadataPath(key), 'utf8'))); }

  private parseRange(value: string | undefined, size: number): { start: number; end: number } | null {
    if (!value) return null;
    const match = /^bytes=(\d*)-(\d*)$/.exec(value.trim());
    if (!match) throw new DomainError('INVALID_RANGE', '不支持的 Range 请求', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
    let start = match[1] ? Number(match[1]) : NaN;
    let end = match[2] ? Number(match[2]) : NaN;
    if (!Number.isFinite(start) && Number.isFinite(end)) { start = Math.max(0, size - end); end = size - 1; }
    else if (Number.isFinite(start) && !Number.isFinite(end)) end = size - 1;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || start >= size) {
      throw new DomainError('INVALID_RANGE', 'Range 超出素材范围', HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE, { size });
    }
    return { start, end: Math.min(end, size - 1) };
  }
}
