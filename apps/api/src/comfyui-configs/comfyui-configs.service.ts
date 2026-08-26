import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type ComfyUiConfig } from '@prisma/client';
import { compileComfyUiWorkflowTemplate, type CreateComfyUiConfigInput, type UpdateComfyUiConfigInput } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';

@Injectable()
export class ComfyUiConfigsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async list(userId: string) {
    const configs = await this.prisma.comfyUiConfig.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } });
    return configs.map((config) => this.toDto(config));
  }

  async create(userId: string, input: CreateComfyUiConfigInput) {
    this.assertAllowedServer(input.serverUrl);
    try {
      return this.toDto(await this.prisma.comfyUiConfig.create({
        data: { userId, name: input.name, serverUrl: this.normalizeServerUrl(input.serverUrl), workflow: input.workflow as Prisma.InputJsonValue },
      }));
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('COMFYUI_CONFIG_EXISTS', '已存在同名 ComfyUI 配置', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async update(userId: string, configId: string, input: UpdateComfyUiConfigInput) {
    await this.requireConfig(userId, configId);
    this.assertAllowedServer(input.serverUrl);
    try {
      return this.toDto(await this.prisma.comfyUiConfig.update({
        where: { id: configId },
        data: { name: input.name, serverUrl: this.normalizeServerUrl(input.serverUrl), workflow: input.workflow as Prisma.InputJsonValue },
      }));
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('COMFYUI_CONFIG_EXISTS', '已存在同名 ComfyUI 配置', HttpStatus.CONFLICT);
      throw error;
    }
  }

  async remove(userId: string, configId: string): Promise<void> {
    const result = await this.prisma.comfyUiConfig.deleteMany({ where: { id: configId, userId } });
    if (!result.count) throw new DomainError('COMFYUI_CONFIG_NOT_FOUND', 'ComfyUI 配置不存在', HttpStatus.NOT_FOUND);
  }

  private async requireConfig(userId: string, configId: string): Promise<ComfyUiConfig> {
    const config = await this.prisma.comfyUiConfig.findFirst({ where: { id: configId, userId } });
    if (!config) throw new DomainError('COMFYUI_CONFIG_NOT_FOUND', 'ComfyUI 配置不存在', HttpStatus.NOT_FOUND);
    return config;
  }

  private assertAllowedServer(value: string): void {
    const hostname = new URL(value).hostname.toLowerCase();
    const allowed = this.config.getOrThrow('COMFYUI_ALLOWED_HOSTS').some((pattern: string) => {
      if (!pattern.startsWith('*.')) return hostname === pattern;
      const suffix = pattern.slice(1);
      return hostname.length > suffix.length && hostname.endsWith(suffix);
    });
    if (!allowed) {
      throw new DomainError('COMFYUI_HOST_REJECTED', 'ComfyUI 服务器不在后端允许列表', HttpStatus.BAD_REQUEST, { hostname });
    }
  }

  private normalizeServerUrl(value: string): string {
    const url = new URL(value);
    if (url.pathname === '/') url.pathname = '';
    return url.toString().replace(/\/$/, '');
  }

  private toDto(config: ComfyUiConfig) {
    return {
      id: config.id,
      name: config.name,
      serverUrl: config.serverUrl,
      workflow: config.workflow,
      template: compileComfyUiWorkflowTemplate(config.workflow as Record<string, unknown>),
      createdAt: config.createdAt.toISOString(),
      updatedAt: config.updatedAt.toISOString(),
    };
  }

  private isUniqueConstraint(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
  }
}
