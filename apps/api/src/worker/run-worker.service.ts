import { hostname } from 'node:os';
import '../config/environment.js';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import pLimit, { type LimitFunction } from 'p-limit';
import { nanoid } from 'nanoid';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { readUpstreamRunDependencies, type UpstreamRunDependency } from '../runs/run-dependencies.js';
import { RunExecutorService } from './run-executor.service.js';

const scanInterval = Number(process.env.WORKER_SCAN_INTERVAL_MS || 1_000);
const staleScanInterval = Math.max(Number(process.env.WORKER_HEARTBEAT_MS || 10_000), 5_000);
const activeNodeStatuses = new Set(['WAITING', 'SUBMITTING', 'RUNNING']);
const activeRunStatuses = new Set(['QUEUED', 'RUNNING', 'PAUSED']);

type DependencyReadiness =
  | { state: 'ready'; dependencies: UpstreamRunDependency[] }
  | { state: 'waiting' }
  | { state: 'failed'; category: string; message: string };

@Injectable()
export class RunWorkerService implements OnApplicationBootstrap {
  private readonly workerId = `${hostname()}-${process.pid}-${nanoid(8)}`;
  private readonly limit: LimitFunction;
  private readonly inFlight = new Set<Promise<void>>();
  private scanning = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: RunExecutorService,
    private readonly config: ConfigService<Environment, true>,
  ) {
    this.limit = pLimit(config.getOrThrow('WORKER_CONCURRENCY'));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.recoverAutoDlOutputMissingRuns();
    await this.recoverStaleRuns();
  }

  async recoverAutoDlOutputMissingRuns(): Promise<void> {
    if (!(await this.prisma.refresh())) return;
    const candidates = await this.prisma.nodeRun.findMany({
      where: {
        provider: 'autodl',
        status: 'FAILED',
        errorCategory: 'AUTODL_VIDEO_OUTPUT_MISSING',
        providerTaskId: { not: null },
        run: { status: { in: ['FAILED', 'NEEDS_REVIEW'] } },
      },
      select: {
        id: true,
        runId: true,
        attempt: true,
        output: true,
        finishedAt: true,
        updatedAt: true,
        run: { select: { status: true, attempt: true } },
      },
    });
    const grouped = new Map<string, typeof candidates>();
    for (const candidate of candidates) {
      if (candidate.attempt !== candidate.run.attempt) continue;
      grouped.set(candidate.runId, [...(grouped.get(candidate.runId) ?? []), candidate]);
    }
    for (const [runId, nodes] of grouped) {
      const attempt = nodes[0]!.attempt;
      await this.prisma.$transaction(async (transaction) => {
        const claim = await transaction.run.updateMany({
          where: { id: runId, attempt, status: { in: ['FAILED', 'NEEDS_REVIEW'] } },
          data: {
            status: 'QUEUED',
            progress: 0,
            workerId: null,
            heartbeatAt: null,
            startedAt: null,
            finishedAt: null,
            errorCategory: null,
            errorMessage: null,
          },
        });
        if (claim.count !== 1) return;
        for (const node of nodes) {
          const currentOutput = node.output && typeof node.output === 'object' && !Array.isArray(node.output)
            ? node.output as Record<string, unknown>
            : {};
          const recorded = typeof currentOutput._autoDlCompletedAt === 'string' ? Date.parse(currentOutput._autoDlCompletedAt) : Number.NaN;
          const completedAt = Number.isFinite(recorded) ? new Date(recorded) : node.finishedAt ?? node.updatedAt;
          await transaction.nodeRun.updateMany({
            where: { id: node.id, status: 'FAILED', errorCategory: 'AUTODL_VIDEO_OUTPUT_MISSING' },
            data: {
              status: 'RUNNING',
              output: { ...currentOutput, _autoDlCompletedAt: completedAt.toISOString() } as Prisma.InputJsonValue,
              errorCategory: null,
              errorMessage: null,
              finishedAt: null,
              heartbeatAt: null,
            },
          });
        }
        await transaction.nodeRun.updateMany({
          where: { runId, attempt, status: 'BLOCKED', errorCategory: 'UPSTREAM_NODE_FAILED' },
          data: { status: 'WAITING', errorCategory: null, errorMessage: null, startedAt: null, finishedAt: null, heartbeatAt: null },
        });
      });
    }
  }

  @Interval('run-scan', scanInterval)
  async scheduledScan(): Promise<void> {
    await this.scan();
  }

  async scan(): Promise<void> {
    if (this.scanning) return;
    if (!(await this.prisma.refresh())) return;
    const available = this.limit.concurrency - this.limit.activeCount - this.limit.pendingCount;
    if (available <= 0) return;
    this.scanning = true;
    try {
      const queued = await this.prisma.run.findMany({
        where: { status: 'QUEUED', user: { queuePausedAt: null } },
        select: { id: true, batchId: true, attempt: true, inputSnapshot: true },
        orderBy: { createdAt: 'asc' },
        take: Math.max(available * 10, 100),
      });
      let claimed = 0;
      for (const run of queued) {
        if (claimed >= available) break;
        const readiness = await this.inspectDependencies(run.inputSnapshot);
        if (readiness.state === 'waiting') continue;
        if (readiness.state === 'failed') {
          await this.failWaitingRun(run.id, run.attempt, readiness.category, readiness.message);
          continue;
        }
        const claim = await this.prisma.run.updateMany({
          where: { id: run.id, status: 'QUEUED', user: { queuePausedAt: null } },
          data: { status: 'RUNNING', workerId: this.workerId, heartbeatAt: new Date(), startedAt: new Date() },
        });
        if (claim.count !== 1) continue;
        if (readiness.dependencies.length) {
          try {
            await this.materializeDependencies(run.id, run.attempt, readiness.dependencies);
          } catch (error) {
            await this.failClaimedRun(
              run.id,
              run.attempt,
              error instanceof Error && error.message === 'UPSTREAM_OUTPUT_UNAVAILABLE' ? 'UPSTREAM_OUTPUT_UNAVAILABLE' : 'UPSTREAM_NODE_FAILED',
              error instanceof Error && error.message === 'UPSTREAM_OUTPUT_UNAVAILABLE'
                ? '等待的上游产物已不可用，请重新运行对应节点'
                : '等待的上游节点未成功完成',
            );
            continue;
          }
        }
        if (run.batchId) await this.prisma.batch.updateMany({ where: { id: run.batchId, status: 'QUEUED' }, data: { status: 'RUNNING' } });
        const promise = this.limit(() => this.executor.execute(run.id, this.workerId)).then(() => undefined).catch(() => undefined);
        this.inFlight.add(promise);
        void promise.finally(() => this.inFlight.delete(promise));
        claimed += 1;
      }
    } finally {
      this.scanning = false;
    }
  }

  @Interval('stale-run-recovery', staleScanInterval)
  async recoverStaleRuns(): Promise<void> {
    if (!(await this.prisma.refresh())) return;
    const cutoff = new Date(Date.now() - this.config.getOrThrow('WORKER_STALE_AFTER_MS'));
    const staleRuns = await this.prisma.run.findMany({
      where: { status: 'RUNNING', heartbeatAt: { lt: cutoff } },
      include: { nodeRuns: { orderBy: { updatedAt: 'desc' } } },
      take: 100,
    });
    for (const run of staleRuns) {
      const ambiguous = run.nodeRuns.find((node) => node.attempt === run.attempt && node.status === 'SUBMITTING' && node.provider && !node.providerTaskId);
      if (ambiguous) {
        await this.prisma.$transaction([
          this.prisma.run.update({
            where: { id: run.id },
            data: {
              status: 'QUEUED',
              workerId: null,
              heartbeatAt: null,
              startedAt: null,
              finishedAt: null,
              errorCategory: null,
              errorMessage: null,
            },
          }),
          this.prisma.nodeRun.update({
            where: { id: ambiguous.id },
            data: { status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: 'Provider 提交结果不确定，需人工确认' },
          }),
        ]);
        continue;
      }
      await this.prisma.run.update({
        where: { id: run.id },
        data: { status: 'QUEUED', workerId: null, heartbeatAt: null, startedAt: null },
      });
      await this.prisma.nodeRun.updateMany({
        where: { runId: run.id, attempt: run.attempt, status: 'RUNNING', providerTaskId: null },
        data: { status: 'WAITING', heartbeatAt: null, startedAt: null },
      });
    }
  }

  async waitForIdle(): Promise<void> {
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }

  private async inspectDependencies(inputSnapshot: unknown): Promise<DependencyReadiness> {
    const dependencies = readUpstreamRunDependencies(inputSnapshot);
    if (!dependencies.length) return { state: 'ready', dependencies };
    const sources = await this.prisma.nodeRun.findMany({
      where: { id: { in: dependencies.map((dependency) => dependency.nodeRunId) } },
      select: { id: true, status: true, output: true, run: { select: { status: true } } },
    });
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    let waiting = false;
    for (const dependency of dependencies) {
      const source = sourceById.get(dependency.nodeRunId);
      if (!source) return { state: 'failed', category: 'UPSTREAM_OUTPUT_UNAVAILABLE', message: '等待的上游运行不存在，请重新运行对应节点' };
      if (source.status === 'SUCCEEDED') {
        if (source.output === null) return { state: 'failed', category: 'UPSTREAM_OUTPUT_UNAVAILABLE', message: '等待的上游运行没有可用产物，请重新运行对应节点' };
        continue;
      }
      if (activeNodeStatuses.has(source.status) && activeRunStatuses.has(source.run.status)) {
        waiting = true;
        continue;
      }
      return { state: 'failed', category: 'UPSTREAM_NODE_FAILED', message: '等待的上游节点未成功完成' };
    }
    return waiting ? { state: 'waiting' } : { state: 'ready', dependencies };
  }

  private async materializeDependencies(runId: string, attempt: number, dependencies: UpstreamRunDependency[]): Promise<void> {
    const sources = await this.prisma.nodeRun.findMany({
      where: { id: { in: dependencies.map((dependency) => dependency.nodeRunId) } },
      include: { artifacts: true },
    });
    const sourceById = new Map(sources.map((source) => [source.id, source]));
    const resolved = dependencies.map((dependency) => ({ dependency, source: sourceById.get(dependency.nodeRunId) }));
    if (resolved.some(({ source }) => !source || source.status !== 'SUCCEEDED' || source.output === null)) throw new Error('UPSTREAM_NODE_FAILED');
    const assetIds = [...new Set(resolved.flatMap(({ source }) => source ? [
      ...this.outputAssetIds(source.output),
      ...source.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []),
    ] : []))];
    if (assetIds.length) {
      const assets = await this.prisma.asset.findMany({
        where: { id: { in: assetIds }, status: 'READY', deletedAt: null },
        select: { id: true },
      });
      if (assets.length !== assetIds.length) throw new Error('UPSTREAM_OUTPUT_UNAVAILABLE');
    }

    await this.prisma.$transaction(async (transaction) => {
      for (const { dependency, source } of resolved) {
        if (!source) continue;
        const existing = await transaction.nodeRun.findUnique({
          where: { runId_nodeId_attempt: { runId, nodeId: dependency.nodeId, attempt } },
        });
        if (existing?.status === 'SUCCEEDED' && existing.output !== null) continue;
        const data = {
          status: 'SUCCEEDED' as const,
          provider: 'cache',
          ...(source.input === null ? {} : { input: source.input as Prisma.InputJsonValue }),
          output: source.output as Prisma.InputJsonValue,
          startedAt: source.startedAt ?? source.finishedAt ?? new Date(),
          finishedAt: source.finishedAt ?? new Date(),
        };
        const destination = existing
          ? await transaction.nodeRun.update({ where: { id: existing.id }, data })
          : await transaction.nodeRun.create({ data: { runId, nodeId: dependency.nodeId, nodeType: source.nodeType, attempt, ...data } });
        if (source.artifacts.length) {
          await transaction.artifact.createMany({
            data: source.artifacts.map((artifact) => ({
              runId,
              nodeRunId: destination.id,
              assetId: artifact.assetId,
              kind: artifact.kind,
              name: artifact.name,
              mimeType: artifact.mimeType,
              textContent: artifact.textContent,
              jsonContent: artifact.jsonContent === null ? Prisma.JsonNull : artifact.jsonContent as Prisma.InputJsonValue,
            })),
          });
        }
        const referencedAssetIds = [...new Set([
          ...this.outputAssetIds(source.output),
          ...source.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []),
        ])];
        if (referencedAssetIds.length) {
          await transaction.assetReference.createMany({
            data: referencedAssetIds.map((assetId) => ({ assetId, runId, nodeId: dependency.nodeId })),
          });
        }
      }
    });
  }

  private async failWaitingRun(runId: string, attempt: number, category: string, message: string): Promise<void> {
    const now = new Date();
    const failed = await this.prisma.run.updateMany({
      where: { id: runId, status: 'QUEUED' },
      data: { status: 'FAILED', progress: 100, errorCategory: category, errorMessage: message, finishedAt: now },
    });
    if (failed.count !== 1) return;
    await this.prisma.nodeRun.updateMany({
      where: { runId, attempt, status: 'WAITING' },
      data: { status: 'BLOCKED', errorCategory: category, errorMessage: message, finishedAt: now },
    });
  }

  private async failClaimedRun(runId: string, attempt: number, category: string, message: string): Promise<void> {
    const now = new Date();
    await this.prisma.run.updateMany({
      where: { id: runId, status: 'RUNNING', workerId: this.workerId },
      data: { status: 'FAILED', progress: 100, workerId: null, heartbeatAt: null, errorCategory: category, errorMessage: message, finishedAt: now },
    });
    await this.prisma.nodeRun.updateMany({
      where: { runId, attempt, status: 'WAITING' },
      data: { status: 'BLOCKED', errorCategory: category, errorMessage: message, finishedAt: now },
    });
  }

  private outputAssetIds(output: unknown): string[] {
    if (!output || typeof output !== 'object' || Array.isArray(output)) return [];
    const assetIds = (output as { assetIds?: unknown }).assetIds;
    return Array.isArray(assetIds) ? assetIds.filter((assetId): assetId is string => typeof assetId === 'string') : [];
  }
}
