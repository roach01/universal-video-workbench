import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { createProjectInputSchema, renameProjectInputSchema, saveCanvasInputSchema, type CreateProjectInput, type SaveCanvasInput } from '@uvb/contracts';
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
  rename(@CurrentUser() user: AuthenticatedUser, @Param('projectId') projectId: string, @Body(new ZodValidationPipe(renameProjectInputSchema)) input: CreateProjectInput) {
    return this.projects.rename(user.id, projectId, input);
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
    return this.canvas.save(user.id, projectId, input);
  }
}
