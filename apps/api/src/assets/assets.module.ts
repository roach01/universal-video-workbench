import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AssetFoldersController } from './asset-folders.controller.js';
import { AssetsController } from './assets.controller.js';
import { AssetsService } from './assets.service.js';
import { R2StorageService } from './r2-storage.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AssetsController, AssetFoldersController],
  providers: [AssetsService, R2StorageService],
  exports: [AssetsService, R2StorageService],
})
export class AssetsModule {}
