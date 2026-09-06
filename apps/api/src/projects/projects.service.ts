import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  projectProductionContextSchema,
  type CreateProjectInput,
  type UpdateProjectSettingsInput,
  type UpdateMvExecutionInput,
} from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, includeDeleted = false) {
    const projects = await this.prisma.project.findMany({
      where: { userId, ...(includeDeleted ? {} : { deletedAt: null }) },
      orderBy: { updatedAt: 'desc' },
    });
    return projects.map((project) => this.toDto(project));
  }

  async create(userId: string, input: CreateProjectInput) {
    const project = await this.prisma.project.create({
      data: {
        userId,
        name: input.name,
        productionContext: projectProductionContextSchema.parse({}) as Prisma.InputJsonValue,
        canvases: {
          create: {
            name: '默认场景',
            sortOrder: 0,
            graph: emptyGraph,
            productionContext: {},
          },
        },
      },
    });
    return this.toDto(project);
  }

  async updateSettings(userId: string, projectId: string, input: UpdateProjectSettingsInput) {
    await this.requireProject(userId, projectId, false);
    const updated = await this.prisma.$transaction(async (transaction) => {
      const lock = await transaction.agentProjectLock.findUnique({ where: { projectId } });
      if (lock) throw new DomainError('AGENT_SESSION_ACTIVE', 'Agent 正在修改该项目，请先停止 Agent', HttpStatus.CONFLICT);
      let productionContext = input.productionContext;
      let contextUpdatedAt: Date | undefined;
      if (productionContext) {
        const current = await transaction.project.findUniqueOrThrow({ where: { id: projectId } });
        contextUpdatedAt = current.updatedAt;
        const saved = projectProductionContextSchema.parse(current.productionContext ?? {});
        const { mvLipSyncPilotNodeIds: _clientSelection, ...editable } = productionContext;
        productionContext = { ...editable, ...(saved.mvLipSyncPilotNodeIds ? { mvLipSyncPilotNodeIds: saved.mvLipSyncPilotNodeIds } : {}) };
      }
      const claimed = await transaction.project.updateMany({
        where: { id: projectId, userId, deletedAt: null, settingsRevision: input.settingsRevision, ...(contextUpdatedAt ? { updatedAt: contextUpdatedAt } : {}) },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(productionContext !== undefined ? { productionContext: productionContext as Prisma.InputJsonValue } : {}),
          settingsRevision: { increment: 1 },
        },
      });
      if (claimed.count !== 1) {
        throw new DomainError('PROJECT_SETTINGS_REVISION_CONFLICT', '项目设置已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, {
          expectedRevision: input.settingsRevision,
        });
      }
      return transaction.project.findUniqueOrThrow({ where: { id: projectId } });
    });
    return this.toDto(updated);
  }

  async updateMvExecution(userId: string, projectId: string, input: UpdateMvExecutionInput) {
    await this.requireProject(userId, projectId, false);
    const updated = await this.prisma.$transaction(async (transaction) => {
      // Execution authorization belongs to the user, including while the Agent
      // owns the creative settings. Merge against the live context to preserve it.
      const current = await transaction.project.findUniqueOrThrow({ where: { id: projectId } });
      const context = projectProductionContextSchema.parse(current.productionContext ?? {});
      const claimed = await transaction.project.updateMany({
        where: { id: projectId, userId, deletedAt: null, settingsRevision: input.settingsRevision, updatedAt: current.updatedAt },
        data: {
          productionContext: { ...context, mvExecution: input.mvExecution } as Prisma.InputJsonValue,
          settingsRevision: { increment: 1 },
        },
      });
      if (claimed.count !== 1) {
        throw new DomainError('PROJECT_SETTINGS_REVISION_CONFLICT', '项目设置已被其他修改更新，请刷新后重试', HttpStatus.CONFLICT, {
          expectedRevision: input.settingsRevision,
        });
      }
      return transaction.project.findUniqueOrThrow({ where: { id: projectId } });
    });
    return this.toDto(updated);
  }

  async softDelete(userId: string, projectId: string): Promise<void> {
    await this.requireProject(userId, projectId, false);
    await this.prisma.project.update({ where: { id: projectId }, data: { deletedAt: new Date() } });
  }

  async restore(userId: string, projectId: string) {
    await this.requireProject(userId, projectId, true);
    const project = await this.prisma.project.update({ where: { id: projectId }, data: { deletedAt: null } });
    return this.toDto(project);
  }

  private async requireProject(userId: string, projectId: string, allowDeleted: boolean) {
    const project = await this.prisma.project.findFirst({ where: { id: projectId, userId, ...(allowDeleted ? {} : { deletedAt: null }) } });
    if (!project) throw new DomainError('PROJECT_NOT_FOUND', '项目不存在', HttpStatus.NOT_FOUND);
    return project;
  }

  private toDto(project: {
    id: string;
    name: string;
    settingsRevision: number;
    productionContext: Prisma.JsonValue | null;
    deletedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  }) {
    return {
      id: project.id,
      name: project.name,
      settingsRevision: project.settingsRevision,
      productionContext: projectProductionContextSchema.parse(project.productionContext ?? {}),
      deletedAt: project.deletedAt?.toISOString() ?? null,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    };
  }
}
