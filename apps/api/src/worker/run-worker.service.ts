import { hostname } from 'node:os';
import '../config/environment.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Interval } from '@nestjs/schedule';
import pLimit, { type LimitFunction } from 'p-limit';
import { nanoid } from 'nanoid';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RunExecutorService } from './run-executor.service.js';

const scanInterval = Number(process.env.WORKER_SCAN_INTERVAL_MS || 1_000);
const staleScanInterval = Math.max(Number(process.env.WORKER_HEARTBEAT_MS || 10_000), 5_000);

@Injectable()
export class RunWorkerService {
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
        select: { id: true, batchId: true },
        orderBy: { createdAt: 'asc' },
        take: available,
      });
      for (const run of queued) {
        const claim = await this.prisma.run.updateMany({
          where: { id: run.id, status: 'QUEUED', user: { queuePausedAt: null } },
          data: { status: 'RUNNING', workerId: this.workerId, heartbeatAt: new Date(), startedAt: new Date() },
        });
        if (claim.count !== 1) continue;
        if (run.batchId) await this.prisma.batch.updateMany({ where: { id: run.batchId, status: 'QUEUED' }, data: { status: 'RUNNING' } });
        const promise = this.limit(() => this.executor.execute(run.id, this.workerId)).then(() => undefined).catch(() => undefined);
        this.inFlight.add(promise);
        void promise.finally(() => this.inFlight.delete(promise));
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
            data: { status: 'NEEDS_REVIEW', workerId: null, heartbeatAt: null, finishedAt: new Date(), errorCategory: 'AMBIGUOUS_SUBMISSION', errorMessage: 'Provider 提交结果不确定，禁止自动重提' },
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
}
