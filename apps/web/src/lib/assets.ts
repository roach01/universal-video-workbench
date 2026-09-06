import type { AssetDto } from '@uvb/contracts';
import { apiJson, resolveApiUrl } from './api';
import type { AssetKind, MediaAsset } from '../types';

export interface AssetListResponse {
  items: AssetDto[];
  total: number;
  page: number;
  pageSize: number;
}

export type MediaUploadPhase = 'preparing' | 'uploading' | 'verifying' | 'complete';

export interface MediaUploadProgress {
  file: File;
  fileIndex: number;
  fileCount: number;
  phase: MediaUploadPhase;
  loaded: number;
  total: number;
  percent: number;
}

export type MediaUploadProgressHandler = (progress: MediaUploadProgress) => void;

export const supportedAssetKinds: AssetKind[] = ['image', 'audio', 'video'];

export async function requestAssetDownload(assetId: string, name: string): Promise<void> {
  const response = await apiJson<{ url: string }>(`assets/${assetId}/download-url`);
  const anchor = document.createElement('a');
  anchor.href = response.url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export async function requestCanvasArtifactArchive(canvasId: string, canvasName: string): Promise<void> {
  const response = await apiJson<{ url: string }>(`runs/artifacts/archive-url?canvasId=${encodeURIComponent(canvasId)}`);
  const anchor = document.createElement('a');
  anchor.href = resolveApiUrl(response.url);
  anchor.download = `${canvasName}-全部产物.zip`;
  anchor.rel = 'noopener';
  try {
    document.body.append(anchor);
    anchor.click();
  } finally {
    anchor.remove();
  }
}

export function assetKindForFile(file: File): AssetKind | null {
  const kind = file.type.split('/')[0] as AssetKind;
  return supportedAssetKinds.includes(kind) ? kind : null;
}

export function formatBytes(value: string | number): string {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

export async function toMediaAsset(asset: AssetDto, resolveMissingUrl = true): Promise<MediaAsset> {
  let url = asset.accessUrl;
  if (!url && resolveMissingUrl) {
    try {
      url = (await apiJson<{ url: string }>(`assets/${asset.id}/url`)).url;
    } catch {
      // Metadata remains usable while an object-store provider is unavailable locally.
    }
  }
  return {
    id: asset.id,
    kind: asset.kind,
    name: asset.originalName,
    sourceType: asset.sourceType,
    folderId: asset.folderId,
    mimeType: asset.mimeType,
    size: asset.size,
    meta: `${asset.mimeType} / ${formatBytes(asset.size)}`,
    ...(asset.imageAnalysis === undefined ? {} : { imageAnalysis: asset.imageAnalysis }),
    ...(url ? { url } : {}),
  };
}

export async function fetchMediaAssets(query: string | { projectId: string } = '', signal?: AbortSignal): Promise<MediaAsset[]> {
  const items: AssetDto[] = [];
  let page = 1;
  while (true) {
    const params = new URLSearchParams(query);
    params.set('page', String(page));
    params.set('pageSize', '100');
    const response = await apiJson<AssetListResponse>(`assets?${params.toString()}`, signal ? { signal } : {});
    items.push(...response.items);
    if (items.length >= response.total || response.items.length === 0) break;
    page += 1;
  }
  // The list endpoint already signs previews in a batch. If storage is down,
  // preserve names instead of repeating one failing URL request per item.
  return Promise.all(items.map(asset => toMediaAsset(asset, false)));
}

export async function uploadMediaFiles(
  files: File[],
  options: { projectId?: string; folderId?: string } = {},
  onProgress?: MediaUploadProgressHandler,
): Promise<MediaAsset[]> {
  const uploadedAssets: MediaAsset[] = [];
  for (const [fileIndex, file] of files.entries()) {
    const kind = assetKindForFile(file);
    if (!kind) throw new Error(`不支持的素材类型：${file.name}`);
    const emit = (phase: MediaUploadPhase, loaded: number) => onProgress?.({
      file,
      fileIndex,
      fileCount: files.length,
      phase,
      loaded,
      total: file.size,
      percent: file.size > 0 ? Math.min(100, Math.round((loaded / file.size) * 100)) : 100,
    });
    emit('preparing', 0);
    const intent = await apiJson<{ asset: AssetDto; uploadUrl: string; requiredHeaders: Record<string, string> }>('assets/upload-intents', {
      method: 'post',
      json: {
        ...(options.projectId ? { projectId: options.projectId } : {}),
        ...(options.folderId ? { folderId: options.folderId } : {}),
        kind,
        fileName: file.name,
        mimeType: file.type,
        size: file.size,
      },
    });
    emit('uploading', 0);
    const etag = await uploadToSignedUrl(intent.uploadUrl, intent.requiredHeaders, file, (loaded) => emit('uploading', loaded));
    emit('verifying', file.size);
    const completed = await apiJson<AssetDto>(`assets/${intent.asset.id}/complete`, {
      method: 'post',
      json: etag ? { etag } : {},
    });
    uploadedAssets.push(await toMediaAsset(completed));
    emit('complete', file.size);
  }
  return uploadedAssets;
}

function uploadToSignedUrl(
  url: string,
  headers: Record<string, string>,
  file: File,
  onProgress: (loaded: number) => void,
): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', url);
    Object.entries(headers).forEach(([key, value]) => request.setRequestHeader(key, value));
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(event.loaded);
    });
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        onProgress(file.size);
        resolve(request.getResponseHeader('etag'));
        return;
      }
      reject(new Error(`${file.name} 上传失败（${request.status}）`));
    });
    request.addEventListener('error', () => reject(new Error(`${file.name} 上传失败，请检查网络后重试`)));
    request.addEventListener('abort', () => reject(new Error(`${file.name} 上传已取消`)));
    request.send(file);
  });
}
