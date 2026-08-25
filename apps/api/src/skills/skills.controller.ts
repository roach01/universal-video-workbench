import { Body, Controller, Get, Param, Patch, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { installGitSkillInputSchema, type InstallGitSkillInput } from '@uvb/contracts';
import { z } from 'zod';
import { JwtAuthGuard } from '../auth/jwt-auth.guard.js';
import { CurrentUser, type AuthenticatedUser } from '../common/current-user.js';
import { DomainError } from '../common/domain-error.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { SkillsService } from './skills.service.js';

const enabledSchema = z.object({ enabled: z.boolean() });

@Controller('skills')
@UseGuards(JwtAuthGuard)
export class SkillsController {
  constructor(private readonly skills: SkillsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.skills.list(user.id);
  }

  @Post('zip')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  installZip(@CurrentUser() user: AuthenticatedUser, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw new DomainError('SKILL_FILE_REQUIRED', '请选择 Skill ZIP');
    return this.skills.installZip(user.id, file.buffer);
  }

  @Post('git')
  installGit(@CurrentUser() user: AuthenticatedUser, @Body(new ZodValidationPipe(installGitSkillInputSchema)) input: InstallGitSkillInput) {
    return this.skills.installGit(user.id, input);
  }

  @Post(':skillId/update')
  update(@CurrentUser() user: AuthenticatedUser, @Param('skillId') skillId: string) {
    return this.skills.updateGit(user.id, skillId);
  }

  @Patch(':skillId')
  setEnabled(@CurrentUser() user: AuthenticatedUser, @Param('skillId') skillId: string, @Body(new ZodValidationPipe(enabledSchema)) input: { enabled: boolean }) {
    return this.skills.setEnabled(user.id, skillId, input.enabled);
  }
}
