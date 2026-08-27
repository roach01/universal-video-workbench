import { Readable } from 'node:stream';
import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { AssetTransferController } from '../src/assets/asset-transfer.controller.js';
import { signAssetToken } from '../src/assets/storage-signing.js';

const secret = 'test-transfer-secret-with-at-least-32-characters';

function response() {
  const output: Record<string, unknown> = {};
  const result = {
    output,
    headersSent: false,
    status: vi.fn(),
    setHeader: vi.fn(),
    json: vi.fn(),
    end: vi.fn(),
    destroy: vi.fn(),
  };
  result.status.mockImplementation((code: number) => { output.status = code; return result; });
  result.setHeader.mockImplementation((name: string, value: string) => { output[name] = value; return result; });
  result.json.mockImplementation((body: unknown) => { output.body = body; result.headersSent = true; return result; });
  result.end.mockImplementation(() => { output.ended = true; result.headersSent = true; return result; });
  result.destroy.mockImplementation(() => { output.destroyed = true; return result; });
  return result;
}

async function listIfPresent(directory: string): Promise<string[]> {
  try { return await fsPromises.readdir(directory); } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function runUpload(body: Uint8Array, size: bigint, casCount: number, contentLength: number | null = body.byteLength, renameFails = false) {
  const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-transfer-test-'));
  const storageKey = 'users/user-1/assets/asset-1';
  const target = path.join(root, ...storageKey.split('/'));
  if (renameFails) await fsPromises.mkdir(target, { recursive: true });
  const prisma = {
    asset: {
      findFirst: vi.fn().mockResolvedValue({ id: 'asset-1', userId: 'user-1', storageDriver: 'local', kind: 'IMAGE', status: 'UPLOADING', size, r2Key: storageKey }),
      updateMany: vi.fn().mockResolvedValue({ count: casCount }),
    },
  };
  const config = { getOrThrow: (key: string) => ({
    ASSET_TRANSFER_SECRET: secret,
    JWT_ACCESS_SECRET: 'fallback-access-secret',
    R2_KEY_PREFIX: 'users',
    ASSET_STORAGE_DRIVER: 'r2',
    ASSET_IMAGE_MAX_BYTES: 25 * 1024 * 1024,
  } as Record<string, unknown>)[key] };
  const localStorage = { filePathFor: vi.fn((key: string) => path.join(root, key)) };
  const controller = new AssetTransferController(prisma as never, config as never, localStorage as never);
  const res = response();
  const token = signAssetToken(secret, 'upload', 'asset-1', 60);
  const request = Readable.from([Buffer.from(body)]) as unknown as import('express').Request;
  const originalDestroy = request.destroy.bind(request);
  const destroy = vi.fn((error?: Error) => originalDestroy(error));
  Object.defineProperty(request, 'destroy', { configurable: true, writable: true, value: destroy });
  Object.defineProperty(request, 'destroyed', { configurable: true, get: () => false });
  Object.assign(request, { headers: contentLength === null ? {} : { 'content-length': String(contentLength) } });

  try {
    await controller.store('asset-1', token, request, res as never);
    return { root, target, prisma, res, request, destroy };
  } catch (error) {
    return { root, target, prisma, res, request, destroy, error };
  }
}

describe('AssetTransferController upload guards', () => {
  it('rejects bytes beyond the declared size and removes the temporary file', async () => {
    const result = await runUpload(Buffer.from('too-large'), 3n, 1);
    try {
      expect(result.res.output.body).toMatchObject({ code: 'ASSET_TOO_LARGE' });
      expect(result.prisma.asset.updateMany).not.toHaveBeenCalled();
      expect(await listIfPresent(path.dirname(result.target))).toEqual([]);
    } finally {
      await fsPromises.rm(result.root, { recursive: true, force: true });
    }
  });

  it('rejects a chunked upload beyond the declared size with 413 JSON before destroying the stream', async () => {
    const result = await runUpload(Buffer.from('too-large'), 3n, 1, null);
    try {
      expect(result.res.output.body).toMatchObject({ code: 'ASSET_TOO_LARGE', requestId: 'unknown' });
      expect(result.res.output.status).toBe(413);
      expect(result.destroy).toHaveBeenCalled();
      expect(result.prisma.asset.updateMany).not.toHaveBeenCalled();
      expect(await listIfPresent(path.dirname(result.target))).toEqual([]);
    } finally {
      await fsPromises.rm(result.root, { recursive: true, force: true });
    }
  });

  it('rejects bytes below the declared size and removes the temporary file', async () => {
    const result = await runUpload(Buffer.from('short'), 10n, 1);
    try {
      expect(result.res.output.body).toMatchObject({ code: 'ASSET_SIZE_MISMATCH' });
      expect(result.prisma.asset.updateMany).not.toHaveBeenCalled();
      expect(await listIfPresent(path.dirname(result.target))).toEqual([]);
    } finally {
      await fsPromises.rm(result.root, { recursive: true, force: true });
    }
  });

  it('does not rename a completed temporary upload when the status CAS loses', async () => {
    const result = await runUpload(Buffer.from('exact'), 5n, 0);
    try {
      expect(result.res.output.body).toMatchObject({ code: 'ASSET_STATE_CHANGED', requestId: 'unknown' });
      expect(result.prisma.asset.updateMany).toHaveBeenCalledOnce();
      expect(await listIfPresent(path.dirname(result.target))).toEqual([]);
    } finally {
      await fsPromises.rm(result.root, { recursive: true, force: true });
    }
  });

  it('resolves a historical local key even when the current prefix changed', async () => {
    const root = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-transfer-history-test-'));
    const historicalKey = 'legacy-users/user-1/assets/asset-1';
    const prisma = {
      asset: {
        findFirst: vi.fn().mockResolvedValue({ id: 'asset-1', userId: 'user-1', storageDriver: 'local', kind: 'IMAGE', status: 'READY', size: 5n, r2Key: historicalKey, mimeType: 'image/png', originalName: 'legacy.png' }),
      },
    };
    const config = { getOrThrow: (key: string) => ({ ASSET_TRANSFER_SECRET: secret, JWT_ACCESS_SECRET: 'fallback-access-secret', R2_KEY_PREFIX: 'current-users', ASSET_STORAGE_DRIVER: 'r2', R2_READ_URL_TTL_SECONDS: 900 } as Record<string, unknown>)[key] };
    const localStorage = { filePathFor: vi.fn((key: string) => path.join(root, key)) };
    const controller = new AssetTransferController(prisma as never, config as never, localStorage as never);
    const res = response();
    const request = Readable.from([]) as unknown as import('express').Request;
    Object.assign(request, { headers: {} });
    const token = signAssetToken(secret, 'read', 'asset-1', 60);

    try {
      await controller.serve('asset-1', token, undefined, request, res as never);
      expect(localStorage.filePathFor).toHaveBeenCalledWith(historicalKey);
      expect(localStorage.filePathFor).not.toHaveBeenCalledWith(expect.stringMatching(/^current-users\//));
    } finally {
      await fsPromises.rm(root, { recursive: true, force: true });
    }
  });

  it('cleans the upload temp file when the final rename fails', async () => {
    const result = await runUpload(Buffer.from('exact'), 5n, 1, 5, true);
    try {
      expect(result.res.output.body).toMatchObject({ code: 'ASSET_TRANSFER_FAILED', requestId: 'unknown' });
      expect(result.prisma.asset.updateMany).toHaveBeenCalledTimes(2);
      expect(result.prisma.asset.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'asset-1', status: 'VERIFYING' },
        data: { status: 'FAILED', failureReason: expect.any(String) },
      });
      expect(await listIfPresent(path.dirname(result.target))).toEqual(['asset-1']);
      expect(await listIfPresent(result.target)).toEqual([]);
    } finally {
      await fsPromises.rm(result.root, { recursive: true, force: true });
    }
  });
});
