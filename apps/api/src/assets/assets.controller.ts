import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { assetKindSchema, completeAssetUploadInputSchema, createAssetUploadInputSchema, updateAssetInputSchema, type CreateAssetUploadInput, type UpdateAssetInput } from '@uvb/contracts';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AssetsService } from './assets.service.js';

const resolveAssetReferencesSchema = z.object({ assetIds: z.array(z.string().trim().min(1).max(128)).max(100) }).strict();

@Controller('assets')
@UseGuards(JwtAuthGuard)
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query('page') page?: string, @Query('pageSize') pageSize?: string, @Query('q') query?: string, @Query('kind') kind?: string, @Query('folderId') folderId?: string, @Query('projectId') projectId?: string) {
    const parsedKind = kind ? assetKindSchema.safeParse(kind) : undefined;
    return this.assets.list(user.id, {
      page: Math.max(1, Number(page) || 1),
      pageSize: Math.min(100, Math.max(1, Number(pageSize) || 30)),
      ...(query?.trim() ? { query: query.trim() } : {}),
      ...(parsedKind?.success ? { kind: parsedKind.data } : {}),
      ...(folderId?.trim() ? { folderId: folderId.trim() } : {}),
      ...(projectId?.trim() ? { projectId: projectId.trim() } : {}),
    });
  }

  @Post('upload-intents')
  createUploadIntent(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createAssetUploadInputSchema)) input: CreateAssetUploadInput) {
    return this.assets.createUploadIntent(user.id, input);
  }

  @Post('resolve')
  @HttpCode(HttpStatus.OK)
  resolveReferences(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(resolveAssetReferencesSchema)) input: z.infer<typeof resolveAssetReferencesSchema>) {
    return this.assets.resolveReferences(user.id, input.assetIds);
  }

  @Post(':assetId/complete')
  complete(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string, @Body(new ZodValidationPipe(completeAssetUploadInputSchema)) input: { etag?: string }) {
    return this.assets.completeUpload(user.id, assetId, input.etag);
  }

  @Get(':assetId/url')
  url(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string) {
    return this.assets.createAccessUrl(user.id, assetId);
  }

  @Get(':assetId/download-url')
  downloadUrl(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string) {
    return this.assets.createDownloadUrl(user.id, assetId);
  }

  @Patch(':assetId')
  update(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string, @Body(new ZodValidationPipe(updateAssetInputSchema)) input: UpdateAssetInput) {
    return this.assets.updateAsset(user.id, assetId, input);
  }

  @Delete(':assetId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string) {
    return this.assets.permanentDelete(user.id, assetId);
  }
}
