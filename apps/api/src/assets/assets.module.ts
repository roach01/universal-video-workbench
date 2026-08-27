import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AssetFoldersController } from './asset-folders.controller.js';
import { AssetStorageService } from './asset-storage.service.js';
import { AssetsController } from './assets.controller.js';
import { AssetsService } from './assets.service.js';
import { LocalStorageController } from './local-storage.controller.js';
import { LocalStorageService } from './local-storage.service.js';
import { R2StorageService } from './r2-storage.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AssetsController, AssetFoldersController, LocalStorageController],
  providers: [AssetsService, AssetStorageService, LocalStorageService, R2StorageService],
  exports: [AssetsService, AssetStorageService],
})
export class AssetsModule {}
