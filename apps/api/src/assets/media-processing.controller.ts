import { MusicSourceService } from './music-source.service.js';
import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { audioSliceSpecSchema } from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { MediaProcessingService } from './media-processing.service.js';
const sliceInput = z.object({ projectId: z.string().min(1), slice: audioSliceSpecSchema });
const exportInput = z.object({ audioAssetId: z.string().min(1) });
@Controller('media')
@UseGuards(JwtAuthGuard)
export class MediaProcessingController {
  constructor(private readonly media: MediaProcessingService, private readonly music: MusicSourceService) {}
  @Get('music/search')
  search(@Query('q') query: string) { return this.music.search(z.string().trim().min(1).max(200).parse(query)); }
  @Post('music/import')
  importMusic(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) { const input = z.object({ projectId: z.string().min(1), songId: z.string().regex(/^\d+$/), title: z.string().min(1).max(200), durationMs: z.number().int().positive().max(900000) }).parse(body); return this.music.import(user.id, input.projectId, input.songId, input.title, input.durationMs); }
  @Get(':assetId/probe')
  inspect(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string) { return this.media.inspect(user.id, assetId); }
  @Post('audio-slices')
  async slice(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(sliceInput)) input: z.infer<typeof sliceInput>) {
    const result = await this.media.slice(user.id, input.projectId, input.slice);
    return { assetId: result.asset.id, sourceHash: result.sourceHash, startMs: result.startMs, endMs: result.endMs };
  }
  @Post('canvases/:canvasId/export')
  export(@CurrentUser() user: AuthenticatedUser, @Param('canvasId') canvasId: string, @Body(new ZodValidationPipe(exportInput)) input: z.infer<typeof exportInput>) { return this.media.exportMv(user.id, canvasId, input.audioAssetId); }
}
