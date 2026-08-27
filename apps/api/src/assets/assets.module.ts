import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment.js';
import { AuthModule } from '../auth/auth.module.js';
import { AssetFoldersController } from './asset-folders.controller.js';
import { AssetTransferController } from './asset-transfer.controller.js';
import { AssetsController } from './assets.controller.js';
import { AssetsService } from './assets.service.js';
import { LocalStorageService } from './local-storage.service.js';
import { R2StorageService } from './r2-storage.service.js';
import { AssetStorage } from './storage.driver.js';

@Module({
  imports: [AuthModule],
  controllers: [AssetsController, AssetFoldersController, AssetTransferController],
  providers: [
    AssetsService,
    R2StorageService,
    LocalStorageService,
    {
      provide: AssetStorage,
      inject: [ConfigService, R2StorageService, LocalStorageService],
      useFactory: (
        config: ConfigService<Environment, true>,
        r2Storage: R2StorageService,
        localStorage: LocalStorageService,
      ) => config.getOrThrow('ASSET_STORAGE_DRIVER') === 'local' ? localStorage : r2Storage,
    },
  ],
  exports: [AssetsService, AssetStorage, R2StorageService, LocalStorageService],
})
export class AssetsModule {}
