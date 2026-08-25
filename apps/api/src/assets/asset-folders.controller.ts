import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { assetKindSchema, createAssetFolderInputSchema, updateAssetFolderInputSchema, type CreateAssetFolderInput, type UpdateAssetFolderInput } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AssetsService } from './assets.service.js';

@Controller('asset-folders')
@UseGuards(JwtAuthGuard)
export class AssetFoldersController {
  constructor(private readonly assets: AssetsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query('kind') kind?: string) {
    const parsed = kind ? assetKindSchema.safeParse(kind) : undefined;
    return this.assets.listFolders(user.id, parsed?.success ? parsed.data : undefined);
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createAssetFolderInputSchema)) input: CreateAssetFolderInput) {
    return this.assets.createFolder(user.id, input);
  }

  @Patch(':folderId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('folderId') folderId: string, @Body(new ZodValidationPipe(updateAssetFolderInputSchema)) input: UpdateAssetFolderInput) {
    return this.assets.updateFolder(user.id, folderId, input);
  }

  @Delete(':folderId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('folderId') folderId: string) {
    return this.assets.deleteFolder(user.id, folderId);
  }
}
