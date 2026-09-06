import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  createCanvasInputSchema,
  createProjectInputSchema,
  duplicateCanvasInputSchema,
  saveCanvasInputSchema,
  updateCanvasSettingsInputSchema,
  updateProjectSettingsInputSchema,
  updateMvExecutionInputSchema,
  type CreateCanvasInput,
  type CreateProjectInput,
  type DuplicateCanvasInput,
  type SaveCanvasInput,
  type UpdateCanvasSettingsInput,
  type UpdateProjectSettingsInput,
  type UpdateMvExecutionInput,
  reviewCanvasCandidateSchema,
  type ReviewCanvasCandidateInput,
} from '@uvb/contracts';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { CanvasService } from './canvas.service.js';
import { ProjectsService } from './projects.service.js';

@Controller('projects')
@UseGuards(JwtAuthGuard)
export class ProjectsController {
  constructor(private readonly projects: ProjectsService, private readonly canvas: CanvasService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Query('includeDeleted') includeDeleted?: string) {
    return this.projects.list(user.id, includeDeleted === 'true');
  }

  @Post()
  create(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(createProjectInputSchema)) input: CreateProjectInput) {
    return this.projects.create(user.id, input);
  }

  @Patch(':projectId')
  updateSettings(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Body(new ZodValidationPipe(updateProjectSettingsInputSchema)) input: UpdateProjectSettingsInput) {
    return this.projects.updateSettings(user.id, projectId, input);
  }

  @Patch(':projectId/mv-execution')
  updateMvExecution(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Body(new ZodValidationPipe(updateMvExecutionInputSchema)) input: UpdateMvExecutionInput) {
    return this.projects.updateMvExecution(user.id, projectId, input);
  }

  @Delete(':projectId')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string) {
    return this.projects.softDelete(user.id, projectId);
  }

  @Post(':projectId/restore')
  restore(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string) {
    return this.projects.restore(user.id, projectId);
  }

  @Get(':projectId/canvas')
  getCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string) {
    return this.canvas.get(user.id, projectId);
  }

  @Put(':projectId/canvas')
  saveCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Body(new ZodValidationPipe(saveCanvasInputSchema)) input: SaveCanvasInput) {
    return this.canvas.saveDefault(user.id, projectId, input);
  }

  @Get(':projectId/canvases')
  listCanvases(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string) {
    return this.canvas.list(user.id, projectId);
  }

  @Post(':projectId/canvases')
  createCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Body(new ZodValidationPipe(createCanvasInputSchema)) input: CreateCanvasInput) {
    return this.canvas.create(user.id, projectId, input);
  }

  @Get(':projectId/canvases/:canvasId')
  getCanvasById(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string) {
    return this.canvas.getById(user.id, projectId, canvasId);
  }

  @Put(':projectId/canvases/:canvasId')
  saveCanvasById(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string, @Body(new ZodValidationPipe(saveCanvasInputSchema)) input: SaveCanvasInput) {
    return this.canvas.save(user.id, projectId, canvasId, input);
  }

  @Patch(':projectId/canvases/:canvasId/settings')
  updateCanvasSettings(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string, @Body(new ZodValidationPipe(updateCanvasSettingsInputSchema)) input: UpdateCanvasSettingsInput) {
    return this.canvas.updateSettings(user.id, projectId, canvasId, input);
  }

  @Post(':projectId/canvases/:canvasId/review')
  reviewCandidate(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string, @Body(new ZodValidationPipe(reviewCanvasCandidateSchema)) input: ReviewCanvasCandidateInput) {
    return this.canvas.reviewCandidate(user.id, projectId, canvasId, input);
  }

  @Post(':projectId/canvases/:canvasId/duplicate')
  duplicateCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string, @Body(new ZodValidationPipe(duplicateCanvasInputSchema)) input: DuplicateCanvasInput) {
    return this.canvas.duplicate(user.id, projectId, canvasId, input);
  }

  @Delete(':projectId/canvases/:canvasId')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteCanvas(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Param('canvasId') canvasId: string) {
    return this.canvas.softDelete(user.id, projectId, canvasId);
  }
}
