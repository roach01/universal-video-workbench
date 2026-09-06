import { hostname } from 'node:os';
import '../config/environment.js';
import { Injectable, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import pLimit, { type LimitFunction } from 'p-limit';
import { nanoid } from 'nanoid';
import { AutoDlConfigService } from '../autodl-config/autodl-config.service.js';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AutoDlService } from '../providers/autodl.service.js';
import { readUpstreamRunDependencies, type UpstreamRunDependency } from '../runs/run-dependencies.js';
import { RunExecutorService } from './run-executor.service.js';

const scanInterval = Number(process.env.WORKER_SCAN_INTERVAL_MS || 1_000);
const staleScanInterval = Math.max(Number(process.env.WORKER_HEARTBEAT_MS || 10_000), 5_000);
const autoDlReconcileInterval = Math.max(Number(process.env.AUTODL_POLL_INTERVAL_MS || 5_000), 1_000);
const activeNodeStatuses = new Set(['WAITING', 'SUBMITTING', 'RUNNING']);
const activeRunStatuses = new Set(['QUEUED', 'RUNNING', 'PAUSED']);
const autoDlOutputMissingCode = 'AUTODL_VIDEO_OUTPUT_MISSING';
const autoDlOutputMissingMessage = 'AutoDL 任务成功，但没有返回视频地址';
const autoDlOutputExpiredMessage = 'AutoDL 任务完成超过等待时限，仍未返回视频地址';
const autoDlAttachmentRace = 'AUTODL_ATTACHMENT_RACE';

type DependencyReadiness =
  | { state: 'ready'; dependencies: UpstreamRunDependency[] }
  | { state: 'waiting' }
  | { state: 'failed'; category: string; message: string };

@Injectable()
export class RunWorkerService implements OnApplicationBootstrap {
  private readonly workerId = `${hostname()}-${process.pid}-${nanoid(8)}`;
  private readonly limit: LimitFunction;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly expiredAutoDlChecks = new Set<string>();
  private scanning = false;
  private reconcilingAutoDl = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly executor: RunExecutorService,
    private readonly config: ConfigService<Environment, true>,
    @Optional() private readonly autoDlConfig?: AutoDlConfigService,
    @Optional() private readonly autoDl?: AutoDlService,
  ) {
    this.limit = pLimit(config.getOrThrow('WORKER_CONCURRENCY'));
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.restoreRequeuedAutoDlOutputMissingRuns();
    void this.reconcileAutoDlOutputMissingRuns().catch(() => undefined);
    await this.recoverStaleRuns();
  }

  @Interval('autodl-output-reconciliation', autoDlReconcileInterval)
  async reconcileAutoDlOutputMissingRuns(): Promise<void> {
    if (this.reconcilingAutoDl || !this.autoDl || !this.autoDlConfig) return;
    this.reconcilingAutoDl = true;
    try {
      if (!(await this.prisma.refresh())) return;
      const candidates = await this.prisma.nodeRun.findMany({
        where: {
          provider: 'autodl',
          status: 'FAILED',
          errorCategory: autoDlOutputMissingCode,
          providerTaskId: { not: null },
          run: { status: { in: ['FAILED', 'NEEDS_REVIEW'] } },
        },
        select: {
          id: true,
          runId: true,
          attempt: true,
          providerTaskId: true,
          output: true,
          finishedAt: true,
          updatedAt: true,
          run: { select: { status: true, attempt: true, userId: true } },
        },
      });
      for (const candidate of candidates) {
        const providerTaskId = candidate.providerTaskId;
        if (!providerTaskId || candidate.attempt !== candidate.run.attempt) continue;
        let output = candidate.output && typeof candidate.output === 'object' && !Array.isArray(candidate.output)
          ? candidate.output as Record<string, unknown>
          : {};
        const recorded = typeof output._autoDlCompletedAt === 'string' ? Date.parse(output._autoDlCompletedAt) : Number.NaN;
        const completedAt = Number.isFinite(recorded) ? new Date(recorded) : candidate.finishedAt ?? candidate.updatedAt;
        if (!Number.isFinite(recorded)) {
          output = { ...output, _autoDlCompletedAt: completedAt.toISOString() };
          const marked = await this.prisma.nodeRun.updateMany({
            where: { id: candidate.id, status: 'FAILED', errorCategory: autoDlOutputMissingCode },
            data: { output: output as Prisma.InputJsonValue },
          });
          if (marked.count !== 1) continue;
        }
        const expired = Date.now() >= completedAt.getTime() + this.config.getOrThrow('AUTODL_JOB_TIMEOUT_MS');
        if (expired && this.expiredAutoDlChecks.has(candidate.id)) continue;

        const savedToken = typeof output._autoDlToken === 'string' && output._autoDlToken.trim() ? output._autoDlToken : undefined;
        let release: (() => void) | undefined;
        try {
          let apiToken = savedToken;
          if (!apiToken) {
            const connection = await this.autoDlConfig.resolve(candidate.run.userId);
            apiToken = connection.apiToken;
            release = connection.release;
          }
          const result = await this.autoDl.queryResult(apiToken, providerTaskId);
          if (result.state === 'ready') {
            await this.queueAutoDlResultAttachment({
              id: candidate.id,
              runId: candidate.runId,
              attempt: candidate.attempt,
              providerTaskId,
            }, output, result.url);
            this.expiredAutoDlChecks.delete(candidate.id);
          } else if (expired) {
            await this.markAutoDlOutputExpired(candidate.id);
          }
        } catch (error) {
          if (error instanceof DomainError && error.code === 'AUTODL_TASK_FAILED') {
            await this.prisma.nodeRun.updateMany({
              where: { id: candidate.id, status: 'FAILED', errorCategory: autoDlOutputMissingCode },
              data: { errorCategory: error.code, errorMessage: error.message },
            });
          } else if (expired) {
            await this.markAutoDlOutputExpired(candidate.id);
          }
        } finally {
          release?.();
        }
      }
    } finally {
      this.reconcilingAutoDl = false;
    }
  }

  async restoreRequeuedAutoDlOutputMissingRuns(): Promise<void> {
    if (!(await this.prisma.refresh())) return;
    const candidates = await this.prisma.nodeRun.findMany({
      where: {
        provider: 'autodl',
        status: 'RUNNING',
        providerTaskId: { not: null },
        run: { status: { in: ['QUEUED', 'RUNNING'] } },
      },
      select: {
        id: true,
        runId: true,
        attempt: true,
        output: true,
        run: {
          select: {
            attempt: true,
            nodeRuns: {
              select: { id: true, attempt: true, status: true, errorCategory: true, errorMessage: true },
            },
          },
        },
      },
    });
    const grouped = new Map<string, typeof candidates>();
    for (const candidate of candidates) {
      if (candidate.attempt !== candidate.run.attempt) continue;
      const output = candidate.output && typeof candidate.output === 'object' && !Array.isArray(candidate.output)
        ? candidate.output as Record<string, unknown>
        : {};
      const completedAt = typeof output._autoDlCompletedAt === 'string' ? Date.parse(output._autoDlCompletedAt) : Number.NaN;
      if (!Number.isFinite(completedAt)) continue;
      const group = grouped.get(candidate.runId);
      if (group) group.push(candidate);
      else grouped.set(candidate.runId, [candidate]);
    }
    for (const [runId, nodes] of grouped) {
      await this.prisma.$transaction(async (transaction) => {
        const restoredIds = new Set<string>();
        for (const node of nodes) {
          const output = node.output as Record<string, unknown>;
          const finishedAt = new Date(Date.parse(output._autoDlCompletedAt as string));
          const restored = await transaction.nodeRun.updateMany({
            where: { id: node.id, status: 'RUNNING', provider: 'autodl', providerTaskId: { not: null } },
            data: {
              status: 'FAILED',
              errorCategory: autoDlOutputMissingCode,
              errorMessage: autoDlOutputMissingMessage,
              startedAt: null,
              finishedAt,
              heartbeatAt: null,
            },
          });
          if (restored.count === 1) restoredIds.add(node.id);
        }
        if (!restoredIds.size) return;
        const attemptNodes = nodes[0]!.run.nodeRuns.filter((node) => node.attempt === nodes[0]!.attempt);
        if (attemptNodes.some((node) => !restoredIds.has(node.id) && activeNodeStatuses.has(node.status))) return;
        const firstReview = attemptNodes.find((node) => node.status === 'NEEDS_REVIEW');
        const firstFailure = attemptNodes.find((node) => !restoredIds.has(node.id) && node.status === 'FAILED');
        await transaction.run.updateMany({
          where: { id: runId, attempt: nodes[0]!.attempt, status: { in: ['QUEUED', 'RUNNING'] } },
          data: {
            status: firstReview ? 'NEEDS_REVIEW' : 'FAILED',
            progress: 100,
            workerId: null,
            heartbeatAt: null,
            finishedAt: new Date(),
            errorCategory: firstReview?.errorCategory ?? firstFailure?.errorCategory ?? autoDlOutputMissingCode,
            errorMessage: firstReview?.errorMessage ?? firstFailure?.errorMessage ?? autoDlOutputMissingMessage,
          },
        });
      });
    }
  }

  private async queueAutoDlResultAttachment(
    candidate: { id: string; runId: string; attempt: number; providerTaskId: string },
    output: Record<string, unknown>,
    resultUrl: string,
  ): Promise<void> {
    try {
      await this.prisma.$transaction(async (transaction) => {
        const nodeClaim = await transaction.nodeRun.updateMany({
          where: {
            id: candidate.id,
            status: 'FAILED',
            errorCategory: autoDlOutputMissingCode,
            providerTaskId: candidate.providerTaskId,
          },
          data: {
            status: 'WAITING',
            output: { ...output, _autoDlResultUrl: resultUrl } as Prisma.InputJsonValue,
            errorCategory: null,
            errorMessage: null,
            finishedAt: null,
            heartbeatAt: null,
          },
        });
        if (nodeClaim.count !== 1) return;
        const runClaim = await transaction.run.updateMany({
          where: { id: candidate.runId, attempt: candidate.attempt, status: { in: ['FAILED', 'NEEDS_REVIEW'] } },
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
        if (runClaim.count !== 1) throw new Error(autoDlAttachmentRace);
        await transaction.nodeRun.updateMany({
          where: { runId: candidate.runId, attempt: candidate.attempt, status: 'BLOCKED', errorCategory: 'UPSTREAM_NODE_FAILED' },
          data: { status: 'WAITING', errorCategory: null, errorMessage: null, startedAt: null, finishedAt: null, heartbeatAt: null },
        });
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== autoDlAttachmentRace) throw error;
    }
  }

  private async markAutoDlOutputExpired(nodeRunId: string): Promise<void> {
    const marked = await this.prisma.nodeRun.updateMany({
      where: { id: nodeRunId, status: 'FAILED', errorCategory: autoDlOutputMissingCode },
      data: { errorMessage: autoDlOutputExpiredMessage },
    });
    if (marked.count === 1) this.expiredAutoDlChecks.add(nodeRunId);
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
        select: { id: true, batchId: true, attempt: true, inputSnapshot: true, stopScheduling: true },
        orderBy: { createdAt: 'asc' },
        take: Math.max(available * 10, 100),
      });
      let claimed = 0;
      for (const run of queued) {
        if (claimed >= available) break;
        const readiness: DependencyReadiness = run.stopScheduling ? { state: 'ready', dependencies: [] } : await this.inspectDependencies(run.inputSnapshot);
        if (readiness.state === 'waiting') continue;
        if (readiness.state === 'failed') {
          await this.failWaitingRun(run.id, run.attempt, readiness.category, readiness.message);
          continue;
        }
        const claim = await this.prisma.run.updateMany({
          where: { id: run.id, status: 'QUEUED', user: { queuePausedAt: null } },
          data: { status: 'RUNNING', progress: 0, workerId: this.workerId, heartbeatAt: new Date(), startedAt: new Date() },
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
              stopScheduling: true,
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
