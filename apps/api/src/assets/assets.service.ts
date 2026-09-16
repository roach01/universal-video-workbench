import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Asset, AssetFolder, AssetKind as PrismaAssetKind, Prisma } from '@prisma/client';
import type { AssetImageAnalysis, AssetKind, CreateAssetFolderInput, CreateAssetUploadInput, UpdateAssetFolderInput, UpdateAssetInput } from '@uvb/contracts';
import { fileTypeFromBuffer } from 'file-type';
import { extension as extensionForMime, lookup as lookupMime } from 'mime-types';
import { nanoid } from 'nanoid';
import sanitizeFilename from 'sanitize-filename';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetStorageService } from './asset-storage.service.js';

const prismaKinds: Record<AssetKind, PrismaAssetKind> = { image: 'IMAGE', audio: 'AUDIO', video: 'VIDEO' };
const apiKinds: Record<PrismaAssetKind, AssetKind> = { IMAGE: 'image', AUDIO: 'audio', VIDEO: 'video' };

function metadataRecord(value: Prisma.JsonValue | null | undefined): Record<string, Prisma.JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, Prisma.JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = item;
  }
  return result;
}

function imageAnalysisFromMetadata(value: Prisma.JsonValue | null | undefined): AssetImageAnalysis | null {
  const analysis = metadataRecord(value).imageAnalysis;
  if (!analysis || typeof analysis !== 'object' || Array.isArray(analysis)) return null;
  return typeof analysis.text === 'string' && typeof analysis.updatedAt === 'string'
    ? { text: analysis.text, updatedAt: analysis.updatedAt }
    : null;
}

function metadataWithImageAnalysis(value: Prisma.JsonValue | null | undefined, analysis: AssetImageAnalysis | null): Prisma.InputJsonObject {
  const next = metadataRecord(value) as Record<string, Prisma.InputJsonValue>;
  if (analysis) next.imageAnalysis = analysis;
  else delete next.imageAnalysis;
  return next;
}

@Injectable()
export class AssetsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: AssetStorageService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async createUploadIntent(userId: string, input: CreateAssetUploadInput) {
    const limit = this.limitFor(input.kind);
    if (input.size > limit) throw new DomainError('ASSET_TOO_LARGE', '素材超过大小限制', HttpStatus.PAYLOAD_TOO_LARGE, { limit });
    this.assertMimeKind(input.kind, input.mimeType, input.fileName);
    if (input.projectId) {
      const count = await this.prisma.project.count({ where: { id: input.projectId, userId, deletedAt: null } });
      if (!count) throw new DomainError('PROJECT_NOT_FOUND', '来源项目不存在', HttpStatus.NOT_FOUND);
    }
    const folderId = await this.resolveFolderId(userId, input.kind, input.folderId);
    this.storage.assertConfigured();
    const id = nanoid(24);
    const key = `${this.storage.keyPrefix()}/${userId}/assets/${id}`;
    const uploadUrl = await this.storage.createUploadUrl(key, input.mimeType, input.size);
    const asset = await this.prisma.asset.create({
      data: {
        id,
        userId,
        folderId,
        sourceProjectId: input.projectId ?? null,
        kind: prismaKinds[input.kind],
        originalName: sanitizeFilename(input.fileName) || `asset-${id}`,
        mimeType: input.mimeType.toLowerCase(),
        size: BigInt(input.size),
        r2Key: key,
      },
    });
    return { asset: this.toDto(asset), uploadUrl, requiredHeaders: { 'Content-Type': input.mimeType } };
  }

  async completeUpload(userId: string, assetId: string, expectedEtag?: string) {
    const asset = await this.requireAsset(userId, assetId, ['UPLOADING', 'FAILED']);
    await this.prisma.asset.update({ where: { id: asset.id }, data: { status: 'VERIFYING', failureReason: null } });
    try {
      const head = await this.storage.head(asset.r2Key);
      if (head.size !== Number(asset.size)) throw new DomainError('ASSET_SIZE_MISMATCH', '上传文件大小与声明不一致');
      if (expectedEtag && head.etag && expectedEtag.replaceAll('"', '') !== head.etag) throw new DomainError('ASSET_ETAG_MISMATCH', '上传文件校验值不一致');
      const detected = await fileTypeFromBuffer(await this.storage.readPrefix(asset.r2Key));
      if (!detected) throw new DomainError('ASSET_TYPE_UNKNOWN', '无法识别素材的真实文件类型');
      this.assertMimeKind(apiKinds[asset.kind], detected.mime, asset.originalName, false);
      const updated = await this.prisma.asset.update({
        where: { id: asset.id },
        data: { status: 'READY', mimeType: detected.mime, etag: head.etag ?? null, failureReason: null },
      });
      return this.toDto(updated);
    } catch (error) {
      const message = error instanceof Error ? error.message : '素材验证失败';
      await this.prisma.asset.update({ where: { id: asset.id }, data: { status: 'FAILED', failureReason: message } });
      throw error;
    }
  }

  async list(userId: string, options: { page: number; pageSize: number; query?: string; kind?: AssetKind; folderId?: string; projectId?: string }) {
    const where: Prisma.AssetWhereInput = {
      userId,
      deletedAt: null,
      status: 'READY' as const,
      ...(options.projectId ? { OR: [
        { sourceType: 'UPLOAD' as const },
        { sourceProjectId: options.projectId },
        // Existing cross-project references must remain usable without loading
        // the account's entire generated history into every canvas.
        { references: { some: { canvas: { projectId: options.projectId } } } },
      ] } : {}),
      ...(options.kind ? { kind: prismaKinds[options.kind] } : {}),
      ...(options.folderId ? { folderId: options.folderId } : {}),
      // Discovery searches stay within user input. Generated outputs are still
      // available by exact reference and in the unfiltered output library.
      ...(options.query ? { originalName: { contains: options.query }, sourceType: 'UPLOAD' as const } : {}),
    };
    const [items, total] = await this.prisma.$transaction([
      this.prisma.asset.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (options.page - 1) * options.pageSize, take: options.pageSize }),
      this.prisma.asset.count({ where }),
    ]);
    const signedItems = await Promise.all(items.map(async (asset) => {
      try {
        return { ...this.toDto(asset), accessUrl: await this.storage.createReadUrl(asset.r2Key, false) };
      } catch {
        return this.toDto(asset);
      }
    }));
    return { items: signedItems, total, page: options.page, pageSize: options.pageSize };
  }

  async resolveReferences(userId: string, assetIds: string[]) {
    const ids = [...new Set(assetIds)];
    if (!ids.length) return { items: [] };
    const assets = await this.prisma.asset.findMany({
      where: { id: { in: ids }, userId, status: 'READY', deletedAt: null },
    });
    const byId = new Map(assets.map(asset => [asset.id, asset]));
    const items = await Promise.all(ids.flatMap(id => {
      const asset = byId.get(id);
      return asset ? [this.signedReference(asset)] : [];
    }));
    return { items };
  }

  private async signedReference(asset: Asset) {
    try {
      return { ...this.toDto(asset), accessUrl: await this.storage.createReadUrl(asset.r2Key, false) };
    } catch {
      return this.toDto(asset);
    }
  }

  async listFolders(userId: string, kind?: AssetKind) {
    const folders = await this.prisma.assetFolder.findMany({
      where: { userId, ...(kind ? { kind: prismaKinds[kind] } : {}) },
      orderBy: [{ kind: 'asc' }, { updatedAt: 'desc' }],
    });
    return folders.map((folder) => this.folderToDto(folder));
  }

  async createFolder(userId: string, input: CreateAssetFolderInput) {
    try {
      const folder = await this.prisma.assetFolder.create({ data: { userId, kind: prismaKinds[input.kind], name: input.name.trim() } });
      return this.folderToDto(folder);
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('ASSET_FOLDER_EXISTS', '同类素材中已存在同名文件夹', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async updateFolder(userId: string, folderId: string, input: UpdateAssetFolderInput) {
    await this.requireFolder(userId, folderId);
    try {
      const folder = await this.prisma.assetFolder.update({ where: { id: folderId }, data: { name: input.name.trim() } });
      return this.folderToDto(folder);
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('ASSET_FOLDER_EXISTS', '同类素材中已存在同名文件夹', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async deleteFolder(userId: string, folderId: string): Promise<void> {
    await this.requireFolder(userId, folderId);
    await this.prisma.assetFolder.delete({ where: { id: folderId } });
  }

  async updateAsset(userId: string, assetId: string, input: UpdateAssetInput) {
    const asset = await this.requireAsset(userId, assetId, ['READY', 'FAILED', 'UPLOADING']);
    if (input.imageAnalysis !== undefined && asset.kind !== 'IMAGE') {
      throw new DomainError('ASSET_IMAGE_ANALYSIS_UNSUPPORTED', '只有图片素材可以保存识图结果', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    if (input.imageAnalysis && asset.status !== 'READY') {
      throw new DomainError('ASSET_NOT_READY', '图片素材尚未就绪，不能保存识图结果', HttpStatus.CONFLICT);
    }
    const imageAnalysis = input.imageAnalysis === undefined ? undefined : input.imageAnalysis === null
      ? null
      : { text: input.imageAnalysis.text.trim(), updatedAt: new Date().toISOString() };
    const data = {
      ...(input.name === undefined ? {} : { originalName: sanitizeFilename(input.name) || asset.originalName }),
      ...(input.folderId === undefined ? {} : { folderId: input.folderId === null ? null : await this.resolveFolderId(userId, apiKinds[asset.kind], input.folderId) }),
      ...(imageAnalysis === undefined ? {} : { metadata: metadataWithImageAnalysis(asset.metadata, imageAnalysis) }),
    };
    return this.toDto(await this.prisma.asset.update({ where: { id: asset.id }, data }));
  }

  async saveImageAnalysis(userId: string, assetId: string, text: string) {
    const asset = await this.requireAsset(userId, assetId, ['READY']);
    if (asset.kind !== 'IMAGE') {
      throw new DomainError('ASSET_IMAGE_ANALYSIS_UNSUPPORTED', '只有图片素材可以保存识图结果', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const analysis = { text: text.trim(), updatedAt: new Date().toISOString() };
    const updated = await this.prisma.asset.update({
      where: { id: asset.id },
      data: { metadata: metadataWithImageAnalysis(asset.metadata, analysis) },
    });
    return this.toDto(updated);
  }

  async createAccessUrl(userId: string, assetId: string, provider = false) {
    const asset = await this.requireAsset(userId, assetId, ['READY']);
    return { url: await this.storage.createReadUrl(asset.r2Key, provider), expiresIn: this.config.getOrThrow(provider ? 'R2_PROVIDER_URL_TTL_SECONDS' : 'R2_READ_URL_TTL_SECONDS') };
  }

  async createProviderReference(userId: string, assetId: string) {
    const asset = await this.requireAsset(userId, assetId, ['READY']);
    return this.storage.createProviderReference(asset.r2Key, asset.mimeType);
  }

  async createDownloadUrl(userId: string, assetId: string) {
    const asset = await this.requireAsset(userId, assetId, ['READY']);
    return { url: await this.storage.createReadUrl(asset.r2Key, false, asset.originalName), expiresIn: this.config.getOrThrow('R2_READ_URL_TTL_SECONDS') };
  }

  async permanentDelete(userId: string, assetId: string): Promise<void> {
    const asset = await this.requireAsset(userId, assetId, ['READY', 'FAILED', 'UPLOADING']);
    const references = await this.prisma.assetReference.count({ where: { assetId } });
    if (references) throw new DomainError('ASSET_IN_USE', '素材仍被画布、版本或运行引用', HttpStatus.CONFLICT, { references });
    await this.storage.delete(asset.r2Key);
    await this.prisma.asset.delete({ where: { id: asset.id } });
  }

  async storeGenerated(input: { userId: string; projectId: string; runId: string; nodeRunId: string; name: string; mimeType: string; body: Uint8Array }) {
    const id = nanoid(24);
    const key = `${this.storage.keyPrefix()}/${input.userId}/assets/${id}`;
    const uploaded = await this.storage.put(key, input.body, input.mimeType);
    const kind = this.kindForMime(input.mimeType);
    const folderId = await this.resolveFolderId(input.userId, kind);
    const asset = await this.prisma.asset.create({
      data: {
        id,
        userId: input.userId,
        folderId,
        sourceProjectId: input.projectId,
        sourceRunId: input.runId ?? null,
        sourceNodeRunId: input.nodeRunId ?? null,
        sourceType: 'GENERATED',
        kind: prismaKinds[kind],
        status: 'READY',
        originalName: sanitizeFilename(input.name) || `generated-${id}`,
        mimeType: input.mimeType,
        size: BigInt(input.body.byteLength),
        r2Key: key,
        etag: uploaded.etag ?? null,
      },
    });
    return asset;
  }

  async storeGeneratedFile(input: { userId: string; projectId: string; runId?: string; nodeRunId?: string; name: string; mimeType: string; filePath: string; metadata?: Prisma.InputJsonValue; sourceType?: 'UPLOAD' | 'GENERATED' }) {
    const stats = await fsPromises.stat(input.filePath);
    const kind = this.kindForMime(input.mimeType);
    if (stats.size > this.limitFor(kind)) throw new DomainError('PROVIDER_RESULT_TOO_LARGE', 'Provider 返回素材超过大小限制', HttpStatus.PAYLOAD_TOO_LARGE);
    const id = nanoid(24);
    const key = `${this.storage.keyPrefix()}/${input.userId}/assets/${id}`;
    const uploaded = await this.storage.putFile(key, input.filePath, stats.size, input.mimeType);
    const folderId = await this.resolveFolderId(input.userId, kind);
    return this.prisma.asset.create({
      data: {
        id,
        userId: input.userId,
        folderId,
        sourceProjectId: input.projectId,
        sourceRunId: input.runId ?? null,
        sourceNodeRunId: input.nodeRunId ?? null,
        sourceType: input.sourceType ?? 'GENERATED',
        kind: prismaKinds[kind],
        status: 'READY',
        originalName: sanitizeFilename(input.name) || `generated-${id}`,
        mimeType: input.mimeType,
        size: BigInt(stats.size),
        r2Key: key,
        etag: uploaded.etag ?? null,
        ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
      },
    });
  }

  async materializeReadyAssets(userId: string, assetIds: string[], directory: string) {
    const uniqueIds = [...new Set(assetIds)];
    const records = await this.prisma.asset.findMany({
      where: { id: { in: uniqueIds }, userId, status: 'READY', deletedAt: null },
      select: { id: true, kind: true, originalName: true, mimeType: true, r2Key: true },
    });
    const byId = new Map(records.map((asset) => [asset.id, asset]));
    const missing = uniqueIds.filter((id) => !byId.has(id));
    if (missing.length) throw new DomainError('ASSET_NOT_FOUND', '上游素材不存在或尚未就绪', HttpStatus.NOT_FOUND, { assetIds: missing });
    const files = new Map<string, string>();
    for (const [index, asset] of records.entries()) {
      const fallbackExtension = path.extname(asset.originalName).slice(1).replace(/[^a-z0-9]/gi, '');
      const extension = extensionForMime(asset.mimeType) || fallbackExtension || 'bin';
      const filePath = path.join(directory, `${index + 1}-${asset.id}.${extension}`);
      await this.storage.downloadToFile(asset.r2Key, filePath);
      files.set(asset.id, filePath);
    }
    return assetIds.map((id) => {
      const asset = byId.get(id)!;
      return { id: asset.id, kind: apiKinds[asset.kind], name: asset.originalName, mimeType: asset.mimeType, filePath: files.get(id)! };
    });
  }

  private async requireAsset(userId: string, assetId: string, statuses: Array<Asset['status']>): Promise<Asset> {
    const asset = await this.prisma.asset.findFirst({ where: { id: assetId, userId, status: { in: statuses }, deletedAt: null } });
    if (!asset) throw new DomainError('ASSET_NOT_FOUND', '素材不存在', HttpStatus.NOT_FOUND);
    return asset;
  }

  private async requireFolder(userId: string, folderId: string): Promise<AssetFolder> {
    const folder = await this.prisma.assetFolder.findFirst({ where: { id: folderId, userId } });
    if (!folder) throw new DomainError('ASSET_FOLDER_NOT_FOUND', '素材文件夹不存在', HttpStatus.NOT_FOUND);
    return folder;
  }

  private async resolveFolderId(userId: string, kind: AssetKind, requestedId?: string): Promise<string | null> {
    const folder = await this.prisma.assetFolder.findFirst({
      where: { userId, kind: prismaKinds[kind], ...(requestedId ? { id: requestedId } : {}) },
      select: { id: true },
      ...(!requestedId ? { orderBy: { createdAt: 'asc' as const } } : {}),
    });
    if (requestedId && !folder) throw new DomainError('ASSET_FOLDER_NOT_FOUND', '素材文件夹不存在或类型不匹配', HttpStatus.NOT_FOUND);
    return folder?.id ?? null;
  }

  private assertMimeKind(kind: AssetKind, mimeType: string, fileName: string, checkExtension = true): void {
    const normalized = mimeType.toLowerCase();
    if (!normalized.startsWith(`${kind}/`)) throw new DomainError('ASSET_KIND_MISMATCH', '素材类型与 MIME 不一致');
    if (!checkExtension) return;
    const inferred = lookupMime(fileName);
    if (inferred && !inferred.startsWith(`${kind}/`)) throw new DomainError('ASSET_EXTENSION_MISMATCH', '文件扩展名与素材类型不一致');
  }

  private kindForMime(mimeType: string): AssetKind {
    const kind = mimeType.split('/')[0];
    if (kind === 'image' || kind === 'audio' || kind === 'video') return kind;
    throw new DomainError('UNSUPPORTED_GENERATED_ASSET', 'Provider 返回了不支持的素材类型');
  }

  private limitFor(kind: AssetKind): number {
    return this.config.getOrThrow({ image: 'ASSET_IMAGE_MAX_BYTES', audio: 'ASSET_AUDIO_MAX_BYTES', video: 'ASSET_VIDEO_MAX_BYTES' }[kind] as 'ASSET_IMAGE_MAX_BYTES');
  }

  private folderToDto(folder: Pick<AssetFolder, 'id' | 'kind' | 'name' | 'createdAt' | 'updatedAt'>) {
    return { id: folder.id, kind: apiKinds[folder.kind], name: folder.name, createdAt: folder.createdAt.toISOString(), updatedAt: folder.updatedAt.toISOString() };
  }

  private toDto(asset: Pick<Asset, 'id' | 'kind' | 'status' | 'originalName' | 'mimeType' | 'size' | 'folderId' | 'sourceProjectId' | 'sourceType' | 'createdAt'> & { metadata?: Prisma.JsonValue | null }) {
    return {
      id: asset.id,
      kind: apiKinds[asset.kind],
      status: asset.status,
      originalName: asset.originalName,
      mimeType: asset.mimeType,
      size: asset.size.toString(),
      folderId: asset.folderId ?? null,
      sourceProjectId: asset.sourceProjectId ?? null,
      sourceType: asset.sourceType,
      createdAt: asset.createdAt.toISOString(),
      imageAnalysis: imageAnalysisFromMetadata(asset.metadata),
    };
  }

  private isUniqueConstraint(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
  }
}
