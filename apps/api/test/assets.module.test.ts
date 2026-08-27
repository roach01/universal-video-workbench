import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { AssetsService } from '../src/assets/assets.service.js';
import { LocalStorageService } from '../src/assets/local-storage.service.js';
import { R2StorageService } from '../src/assets/r2-storage.service.js';
import { AssetStorage } from '../src/assets/storage.driver.js';
import type { Environment } from '../src/config/environment.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const values = {
  ASSET_STORAGE_DRIVER: 'r2' as 'r2' | 'local',
  STORAGE_LOCAL_ROOT: 'D:\\uvb-test-storage',
  ASSET_LOCAL_URL_ORIGIN: 'http://127.0.0.1:55000',
  ASSET_TRANSFER_SECRET: '',
  R2_REGION: 'auto',
  R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_BUCKET_NAME: 'assets',
};

describe('AssetsModule dependency wiring', () => {
  async function compile(driver: 'r2' | 'local') {
    const config = {
      getOrThrow: (key: keyof typeof values) => key === 'ASSET_STORAGE_DRIVER' ? driver : values[key],
    } as unknown as ConfigService<Environment, true>;
    return Test.createTestingModule({
      providers: [
        AssetsService,
        R2StorageService,
        LocalStorageService,
        { provide: PrismaService, useValue: {} },
        { provide: ConfigService, useValue: config },
        {
          provide: AssetStorage,
          inject: [ConfigService, R2StorageService, LocalStorageService],
          useFactory: (
            selectedConfig: ConfigService<Environment, true>,
            r2Storage: R2StorageService,
            localStorage: LocalStorageService,
          ) => selectedConfig.getOrThrow('ASSET_STORAGE_DRIVER') === 'local' ? localStorage : r2Storage,
        },
      ],
    }).compile();
  }

  it.each([
    ['local', LocalStorageService],
    ['r2', R2StorageService],
  ] as const)('resolves AssetsService and the %s selected storage', async (driver, expectedStorage) => {
    const module = await compile(driver);

    expect(module.get(AssetsService)).toBeInstanceOf(AssetsService);
    expect(module.get(AssetStorage)).toBeInstanceOf(expectedStorage);
    expect(module.get(AssetStorage)).toBe(driver === 'local' ? module.get(LocalStorageService) : module.get(R2StorageService));
  });
});
