import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Res, UseGuards } from '@nestjs/common';
import { abandonSubmissionInputSchema, confirmSubmissionNotCreatedInputSchema, createRunInputSchema, type AbandonSubmissionInput, type ConfirmSubmissionNotCreatedInput, type CreateRunInput } from '@uvb/contracts';
import { create as createContentDisposition } from 'content-disposition';
import type { Response } from 'express';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CanvasArtifactArchiveTokenService } from './canvas-artifact-archive-token.service.js';
import { RunsService } from './runs.service.js';

const batchSchema = z.object({ projectId: z.string().min(1), canvasId: z.string().min(1).optional(), variables: z.array(z.record(z.string(), z.unknown())).min(1).max(100) });

async function writeCanvasArtifactArchive(runs: RunsService, userId: string, canvasId: string, response: Response) {
  const prepared = await runs.prepareCanvasArtifactArchive(userId, canvasId);
  response.setHeader('Content-Type', 'application/zip');
  response.setHeader('Content-Disposition', createContentDisposition(prepared.fileName));
  response.setHeader('Cache-Control', 'private, no-store');
  await prepared.writeTo(response);
}

@Controller()
@UseGuards(JwtAuthGuard)
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly archiveTokens: CanvasArtifactArchiveTokenService,
  ) {}

  @Post('runs')
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createRunInputSchema)) input: CreateRunInput) {
    return this.runs.create(user.id, input);
  }

  @Get('runs')
  list(@CurrentUser() user: AuthenticatedUser, @Query('projectId') projectId?: string, @Query('canvasId') canvasId?: string) {
    return this.runs.list(user.id, projectId, canvasId);
  }

  @Post('runs/queue/pause')
  @HttpCode(HttpStatus.NO_CONTENT)
  pauseQueue(@CurrentUser() user: AuthenticatedUser) {
    return this.runs.pauseQueue(user.id);
  }

  @Post('runs/queue/resume')
  @HttpCode(HttpStatus.NO_CONTENT)
  resumeQueue(@CurrentUser() user: AuthenticatedUser) {
    return this.runs.resumeQueue(user.id);
  }

  @Get('runs/node-runtimes')
  listNodeRuntimes(
    @CurrentUser() user: AuthenticatedUser,
    @Query('canvasId', new ZodValidationPipe(z.string().min(1))) canvasId: string,
  ) {
    return this.runs.listNodeRuntimes(user.id, canvasId);
  }

  @Get('runs/artifacts/archive')
  async downloadCanvasArtifacts(
    @CurrentUser() user: AuthenticatedUser,
    @Query('canvasId', new ZodValidationPipe(z.string().min(1))) canvasId: string,
    @Res() response: Response,
  ) {
    await writeCanvasArtifactArchive(this.runs, user.id, canvasId, response);
  }

  @Get('runs/artifacts/archive-url')
  createCanvasArtifactArchiveUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Query('canvasId', new ZodValidationPipe(z.string().min(1))) canvasId: string,
  ) {
    return this.archiveTokens.issue(user.id, canvasId);
  }

  @Get('runs/candidates/:assetId/provenance')
  candidateProvenance(@CurrentUser() user: AuthenticatedUser, @Param('assetId') assetId: string) {
    return this.runs.candidateProvenance(user.id, assetId);
  }

  @Post('runs/:runId/stop-scheduling')
  stopScheduling(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.stopScheduling(user.id, runId);
  }

  @Get('runs/:runId')
  detail(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.detail(user.id, runId);
  }

  @Post('runs/:runId/pause')
  pause(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.pause(user.id, runId);
  }

  @Post('runs/:runId/resume')
  resume(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.resume(user.id, runId);
  }

  @Post('runs/:runId/cancel')
  cancel(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.cancel(user.id, runId);
  }

  @Post('runs/:runId/retry')
  retry(@CurrentUser() user: AuthenticatedUser, @Param('runId') runId: string) {
    return this.runs.retry(user.id, runId);
  }

  @Post('runs/:runId/nodes/:nodeRunId/confirm-not-created')
  confirmSubmissionNotCreated(
    @CurrentUser() user: AuthenticatedUser,
    @Param('runId') runId: string,
    @Param('nodeRunId') nodeRunId: string,
    @Body(new ZodValidationPipe(confirmSubmissionNotCreatedInputSchema)) input: ConfirmSubmissionNotCreatedInput,
  ) {
    return this.runs.confirmSubmissionNotCreated(user.id, runId, nodeRunId, input);
  }

  @Post('runs/:runId/nodes/:nodeRunId/abandon-submission')
  abandonSubmission(
    @CurrentUser() user: AuthenticatedUser,
    @Param('runId') runId: string,
    @Param('nodeRunId') nodeRunId: string,
    @Body(new ZodValidationPipe(abandonSubmissionInputSchema)) input: AbandonSubmissionInput,
  ) {
    return this.runs.abandonSubmission(user.id, runId, nodeRunId, input);
  }

  @Post('batches')
  createBatch(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(batchSchema)) input: z.infer<typeof batchSchema>) {
    return this.runs.createBatch(user.id, input);
  }

  @Get('batches')
  listBatches(@CurrentUser() user: AuthenticatedUser, @Query('projectId') projectId?: string, @Query('canvasId') canvasId?: string) {
    return this.runs.listBatches(user.id, projectId, canvasId);
  }

  @Post('batches/:batchId/pause')
  pauseBatch(@CurrentUser() user: AuthenticatedUser, @Param('batchId') batchId: string) {
    return this.runs.pauseBatch(user.id, batchId);
  }

  @Post('batches/:batchId/resume')
  resumeBatch(@CurrentUser() user: AuthenticatedUser, @Param('batchId') batchId: string) {
    return this.runs.resumeBatch(user.id, batchId);
  }

  @Post('batches/:batchId/cancel')
  cancelBatch(@CurrentUser() user: AuthenticatedUser, @Param('batchId') batchId: string) {
    return this.runs.cancelBatch(user.id, batchId);
  }
}

@Controller()
export class CanvasArtifactDownloadsController {
  constructor(
    private readonly runs: RunsService,
    private readonly archiveTokens: CanvasArtifactArchiveTokenService,
  ) {}

  @Get('runs/artifacts/archive-download/:token')
  async download(@Param('token') token: string, @Res() response: Response) {
    const payload = this.archiveTokens.verify(token);
    await writeCanvasArtifactArchive(this.runs, payload.userId, payload.canvasId, response);
  }
}
