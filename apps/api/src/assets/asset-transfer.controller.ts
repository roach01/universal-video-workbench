import { createReadStream, createWriteStream, promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Controller, Get, HttpStatus, Param, Put, Query, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Asset } from '@prisma/client';
import type { Request, Response } from 'express';
import { create as createContentDisposition } from 'content-disposition';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { LocalStorageService } from './local-storage.service.js';
import { parseRange } from './range.js';
import { transferSecret, verifyAssetToken } from './storage-signing.js';

type AssetTransferRequest = Request & { requestId?: string };

/**
 * Token-authenticated byte transfer endpoints for the local storage driver.
 * They exist so browser flows keep the presigned-URL property of the R2
 * driver: no cookies, no Authorization header, just an HMAC token issued by
 * `createUploadIntent` / `createAccessUrl`. Each request is enabled only for
 * assets whose persisted storage driver is `local`, so historical local assets
 * keep working after the global default switches to another driver.
 */
@Controller('assets')
export class AssetTransferController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Environment, true>,
    private readonly localStorage: LocalStorageService,
  ) {}

  @Put(':assetId/content')
  async store(@Param('assetId') assetId: string, @Query('token') token: string | undefined, @Req() request: AssetTransferRequest, @Res() response: Response): Promise<void> {
    let temporaryPath: string | undefined;
    let transferErrorResponded = false;
    try {
      const asset = await this.requireTransferable('upload', assetId, token, ['UPLOADING', 'FAILED']);
      const declaredSize = Number(asset.size);
      if (!Number.isSafeInteger(declaredSize) || declaredSize < 0) throw new DomainError('ASSET_SIZE_MISMATCH', '素材声明大小不合法');
      const limit = Math.min(declaredSize, this.limitFor(asset.kind));
      const declaredLength = Number(request.headers['content-length']);
      if (Number.isFinite(declaredLength) && declaredLength > limit) throw new DomainError('ASSET_TOO_LARGE', '素材超过声明或类型大小限制', HttpStatus.PAYLOAD_TOO_LARGE);
      const target = this.storageKeyPath(asset);
      await fsPromises.mkdir(path.dirname(target), { recursive: true });
      temporaryPath = `${target}.upload-${Math.random().toString(36).slice(2)}`;
      let received = 0;
      let overflow: DomainError | undefined;
      await pipeline(request, new Transform({
        transform: (chunk: Buffer, _encoding, callback) => {
          received += chunk.byteLength;
          if (received > limit) {
            overflow = new DomainError('ASSET_TOO_LARGE', '素材超过声明或类型大小限制', HttpStatus.PAYLOAD_TOO_LARGE);
            if (!response.headersSent) {
              this.respondError(response, overflow, false, request.requestId);
              transferErrorResponded = true;
            }
            // Send the 413 body before terminating the incoming stream. The explicit
            // destroy is safe after headers are sent and prevents more request bytes.
            request.destroy();
            callback(overflow);
            return;
          }
          callback(null, chunk);
        },
      }), createWriteStream(temporaryPath, { flags: 'wx' }));
      if (overflow) throw overflow;
      if (received !== declaredSize) throw new DomainError('ASSET_SIZE_MISMATCH', '上传文件大小与声明不一致');
      const claimed = await this.prisma.asset.updateMany({
        where: { id: asset.id, status: { in: ['UPLOADING', 'FAILED'] } },
        data: { status: 'VERIFYING', failureReason: null },
      });
      if (claimed.count === 0) throw new DomainError('ASSET_STATE_CHANGED', '素材状态已变化，请重新获取上传地址', HttpStatus.CONFLICT);
      try {
        await fsPromises.rename(temporaryPath, target);
      } catch (error) {
        await fsPromises.rm(temporaryPath, { force: true });
        temporaryPath = undefined;
        const failureReason = error instanceof Error ? error.message : '本地素材落盘失败';
        await this.prisma.asset.updateMany({
          where: { id: asset.id, status: 'VERIFYING' },
          data: { status: 'FAILED', failureReason },
        });
        throw error;
      }
      temporaryPath = undefined;
      response.status(HttpStatus.NO_CONTENT).end();
    } catch (error) {
      if (temporaryPath) await fsPromises.rm(temporaryPath, { force: true });
      if (!transferErrorResponded) this.respondError(response, error, request.destroyed && response.headersSent, request.requestId);
    }
  }

  @Get(':assetId/file')
  async serve(@Param('assetId') assetId: string, @Query('token') token: string | undefined, @Query('download') download: string | undefined, @Req() request: AssetTransferRequest, @Res() response: Response): Promise<void> {
    try {
      const asset = await this.requireTransferable('read', assetId, token, ['READY']);
      const filePath = this.storageKeyPath(asset);
      let stats;
      try {
        stats = await fsPromises.stat(filePath);
      } catch {
        throw new DomainError('ASSET_NOT_FOUND', '素材文件不存在于本地存储', HttpStatus.NOT_FOUND);
      }
      const range = parseRange(request.headers.range ?? null, stats.size);
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Cache-Control', `private, max-age=${this.config.getOrThrow('R2_READ_URL_TTL_SECONDS')}`);
      response.setHeader('Content-Type', asset.mimeType);
      if (download !== undefined) {
        response.setHeader('Content-Disposition', createContentDisposition(asset.originalName));
      }
      if (range) {
        if (!range.valid) {
          response.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE).setHeader('Content-Range', `bytes */${stats.size}`).end();
          return;
        }
        response.status(HttpStatus.PARTIAL_CONTENT);
        response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${stats.size}`);
        response.setHeader('Content-Length', String(range.end - range.start + 1));
        await pipeline(createReadStream(filePath, { start: range.start, end: range.end }), response);
        return;
      }
      response.setHeader('Content-Length', String(stats.size));
      await pipeline(createReadStream(filePath), response);
    } catch (error) {
      this.respondError(response, error, false, request.requestId);
    }
  }

  private async requireTransferable(purpose: 'upload' | 'read', assetId: string, token: string | undefined, statuses: Array<Asset['status']>): Promise<Asset> {
    if (!verifyAssetToken(transferSecret(this.config), token, purpose, assetId)) {
      throw new DomainError('INVALID_ASSET_TOKEN', '素材传输令牌不合法或已过期', HttpStatus.UNAUTHORIZED);
    }
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, deletedAt: null, status: { in: statuses } } });
    if (!asset) throw new DomainError('ASSET_NOT_FOUND', '素材不存在', HttpStatus.NOT_FOUND);
    if (asset.storageDriver !== 'local') throw new DomainError('ASSET_TRANSFER_DISABLED', '该素材不属于本地存储驱动', HttpStatus.NOT_FOUND);
    return asset;
  }

  /** Resolves the persisted object key instead of trusting any client input. */
  private storageKeyPath(asset: Pick<Asset, 'r2Key'>): string {
    return this.localStorage.filePathFor(asset.r2Key);
  }

  private respondError(response: Response, error: unknown, skipResponse: boolean, requestId?: string): void {
    if (skipResponse) {
      response.destroy();
      return;
    }
    const status = error instanceof DomainError ? error.getStatus() : HttpStatus.BAD_REQUEST;
    const code = error instanceof DomainError ? error.code : 'ASSET_TRANSFER_FAILED';
    const message = error instanceof Error ? error.message : '素材传输失败';
    const details = error instanceof DomainError ? error.details : undefined;
    if (!response.headersSent) {
      response.status(status).json({
        code,
        message,
        ...(details === undefined ? {} : { details }),
        requestId: requestId ?? 'unknown',
      });
    } else response.destroy();
  }

  private limitFor(kind: Asset['kind']): number {
    return this.config.getOrThrow({
      IMAGE: 'ASSET_IMAGE_MAX_BYTES',
      AUDIO: 'ASSET_AUDIO_MAX_BYTES',
      VIDEO: 'ASSET_VIDEO_MAX_BYTES',
    }[kind] as 'ASSET_IMAGE_MAX_BYTES');
  }
}
