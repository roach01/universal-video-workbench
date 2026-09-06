import { MusicSourceService } from './music-source.service.js';
import { MediaProcessingService } from './media-processing.service.js';
import { MediaProcessingController } from './media-processing.controller.js';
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
  controllers: [MediaProcessingController, AssetsController, AssetFoldersController, LocalStorageController],
  providers: [MusicSourceService, MediaProcessingService, AssetsService, AssetStorageService, LocalStorageService, R2StorageService],
  exports: [MusicSourceService, MediaProcessingService, AssetsService, AssetStorageService],
})
export class AssetsModule {}
