import { HttpStatus, Injectable } from '@nestjs/common';
import type { CreateProjectInput } from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyGraph = { nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } };

@Injectable()
export class ProjectsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(userId: string, includeDeleted = false) {
    const projects = await this.prisma.project.findMany({
      where: { userId, ...(includeDeleted ? {} : { deletedAt: null }) },
      orderBy: { updatedAt: 'desc' },
    });
    return projects.map(this.toDto);
  }

  async create(userId: string, input: CreateProjectInput) {
    const project = await this.prisma.project.create({
      data: { userId, name: input.name, canvas: { create: { graph: emptyGraph } } },
    });
    return this.toDto(project);
  }

  async rename(userId: string, projectId: string, input: CreateProjectInput) {
    await this.requireProject(userId, projectId, true);
    const project = await this.prisma.project.update({ where: { id: projectId }, data: { name: input.name } });
    return this.toDto(project);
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

  private toDto(project: { id: string; name: string; deletedAt: Date | null; createdAt: Date; updatedAt: Date }) {
    return {
      id: project.id,
      name: project.name,
      deletedAt: project.deletedAt?.toISOString() ?? null,
      createdAt: project.createdAt.toISOString(),
      updatedAt: project.updatedAt.toISOString(),
    };
  }
}
