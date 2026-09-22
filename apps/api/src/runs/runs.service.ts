import { promises as fsPromises } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type Run, type RunMode } from '@prisma/client';
import { ZipArchive } from 'archiver';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  AUTO_DL_DEFAULT_MODEL,
  abandonSubmissionInputSchema,
  canvasGraphSchema,
  comfyUiVideoAssetMetadataSchema,
  compileComfyUiWorkflowTemplate,
  confirmSubmissionNotCreatedInputSchema,
  normalizeSceneProductionContext,
  nodeReferenceAssetIds,
  resolveRunDiagnostic,
  sceneProductionContextSchema,
  validateRunnableGraph,
  type AssetKind,
  type AbandonSubmissionInput,
  type CandidateProvenanceDto,
  type CanvasGraph,
  type CanvasNode,
  type ComfyUiSeedValue,
  type ComfyUiWorkflowTemplate,
  type CreateRunInput,
  type ConfirmSubmissionNotCreatedInput,
  type AutoDlModelCapability,
} from '@uvb/contracts';
import { uniq } from 'lodash-es';
import { extension as extensionForMime } from 'mime-types';
import sanitizeFilename from 'sanitize-filename';
import { AssetsService } from '../assets/assets.service.js';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { selectGroupGraph, selectNodeIds, selectVideoInputNodeIds } from './run-selection.js';
import { isManagedH3Node, preflightH3CanvasNode, type H3PreflightIssue } from '../mv/h3-preflight.js';

function outputAssetIds(output: unknown): string[] {
  if (!output || typeof output !== 'object' || Array.isArray(output)) return [];
  const assetIds = (output as { assetIds?: unknown }).assetIds;
  return Array.isArray(assetIds) ? assetIds.filter((assetId): assetId is string => typeof assetId === 'string') : [];
}

function jsonRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
}

function nonnegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function mediaDrawProgress(
  nodeType: string,
  status: string,
  input: unknown,
  output: unknown,
): { completed: number; requested: number; remaining: number } | null {
  if (nodeType !== 'generate.image' && nodeType !== 'generate.video') return null;
  const inputRecord = jsonRecord(input);
  const outputRecord = jsonRecord(output);
  const requested = positiveInteger(outputRecord?.generationCount)
    ?? positiveInteger(inputRecord?.generationCount)
    ?? 1;
  const completed = Math.min(
    requested,
    status === 'SUCCEEDED'
      ? requested
      : nonnegativeInteger(outputRecord?._completedDraws) ?? Math.min(outputAssetIds(output).length, requested),
  );
  return { completed, requested, remaining: requested - completed };
}

function canResumeProviderTask(errorCategory: string | null, status: string): boolean {
  if (status === 'CANCELLED') return true;
  if (!errorCategory) return false;
  return !/(?:TASK_FAILED|SUBMISSION_REJECTED|WORKFLOW_REJECTED|RESPONSE_INVALID|STATUS_UNKNOWN|TASK_INVALID)$/.test(errorCategory);
}

interface ReusableNodeResult {
  nodeId: string;
  input: Prisma.JsonValue | null;
  output: Prisma.JsonValue;
  startedAt: Date | null;
  finishedAt: Date | null;
  artifacts: Array<{
    assetId: string | null;
    kind: 'TEXT' | 'JSON' | 'IMAGE' | 'AUDIO' | 'VIDEO' | 'FILE';
    name: string;
    mimeType: string;
    textContent: string | null;
    jsonContent: Prisma.JsonValue | null;
  }>;
}

interface ActiveNodeResult {
  nodeId: string;
  nodeRunId: string;
}

const prismaAssetKinds: Partial<Record<string, AssetKind>> = { IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio' };
const activeNodeRunStatuses = new Set(['WAITING', 'SUBMITTING', 'RUNNING']);
const activeRunStatuses = new Set(['QUEUED', 'RUNNING', 'PAUSED']);

type CanvasArchiveArtifact = {
  assetId: string | null;
  kind: 'TEXT' | 'JSON' | 'IMAGE' | 'AUDIO' | 'VIDEO' | 'FILE';
  name: string;
  mimeType: string;
  textContent: string | null;
  jsonContent: unknown | null;
};

type CanvasArchiveEntry = {
  archivePath: string;
  assetId?: string;
  content?: Buffer;
};

export interface PreparedCanvasArtifactArchive {
  fileName: string;
  writeTo(destination: Writable): Promise<void>;
}

function archiveTimestamp(date = new Date()): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

function safeArchiveName(value: string, fallback: string): string {
  return sanitizeFilename(value).trim() || fallback;
}

function artifactFileName(artifact: CanvasArchiveArtifact): string {
  const safeName = safeArchiveName(artifact.name, '产物');
  if (path.extname(safeName)) return safeName;
  const extension = artifact.kind === 'TEXT' ? 'txt'
    : artifact.kind === 'JSON' ? 'json'
      : extensionForMime(artifact.mimeType) || 'bin';
  return `${safeName}.${extension}`;
}

function uniqueArchivePath(folder: string, fileName: string, used: Set<string>): string {
  const extension = path.extname(fileName);
  const stem = extension ? fileName.slice(0, -extension.length) : fileName;
  let candidate = `${folder}/${fileName}`;
  let sequence = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${folder}/${stem}-${sequence}${extension}`;
    sequence += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function publicNodeOutput(value: Prisma.JsonValue | null): Prisma.JsonValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const output = Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith('_')));
  if (typeof value._autoDlCompletedAt === 'string') output.providerCompletedAt = value._autoDlCompletedAt;
  return output;
}

@Injectable()
export class RunsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: AssetsService,
  ) {}

  async create(userId: string, input: CreateRunInput, batchId?: string) {
    const canvas = await this.prisma.canvas.findFirst({
      where: {
        projectId: input.projectId,
        deletedAt: null,
        ...(input.canvasId ? { id: input.canvasId } : {}),
        project: { userId, deletedAt: null },
      },
      include: { project: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    if (!canvas) throw new DomainError('PROJECT_NOT_FOUND', '项目或画布不存在', HttpStatus.NOT_FOUND);
    const parsed = canvasGraphSchema.safeParse(canvas.graph);
    if (!parsed.success) throw new DomainError('INVALID_CANVAS', '画布数据不合法', HttpStatus.UNPROCESSABLE_ENTITY, parsed.error.flatten());
    let runnableGraph = parsed.data;
    if (input.mode === 'GROUP') {
      try { runnableGraph = selectGroupGraph(parsed.data, input.targetGroupId); }
      catch (error) { throw new DomainError('INVALID_RUN_TARGET', error instanceof Error ? error.message : '运行目标不合法'); }
    }
    const validation = validateRunnableGraph(runnableGraph);
    if (!validation.valid) throw new DomainError('CANVAS_NOT_RUNNABLE', '画布当前无法运行', HttpStatus.UNPROCESSABLE_ENTITY, { errors: validation.errors });
    const sceneContext = normalizeSceneProductionContext(sceneProductionContextSchema.parse(canvas.productionContext ?? {}));
    const executionGraph = canvasGraphSchema.parse(runnableGraph);
    // Production variables are retired. Keep the stored graph for history, but
    // submit only the node's authored prompt and explicit connected references.
    for (const node of executionGraph.nodes) {
      delete node.productionContext;
      if (node.type !== 'generate.video') continue;
      const prior = node.config.productionCompilation;
      if (prior?.compiledPrompt === (node.config.content?.template ?? node.config.prompt)) {
        node.config.prompt = prior.authoredPrompt;
        if (node.config.content) node.config.content = { ...node.config.content, template: prior.authoredPrompt, html: '' };
      }
      delete node.config.productionCompilation;
    }
    for (const group of executionGraph.groups ?? []) delete group.productionContext;

    let selectedIds: string[];
    try {
      selectedIds = selectNodeIds(runnableGraph, input.mode, input.targetNodeId, input.targetGroupId);
    } catch (error) {
      throw new DomainError('INVALID_RUN_TARGET', error instanceof Error ? error.message : '运行目标不合法');
    }
    if (!selectedIds.length) throw new DomainError('EMPTY_RUN', '没有可运行的节点');
    if (input.mode !== 'BATCH') {
      const runDelegate = this.prisma.run as unknown as {
        findFirst?: (args: unknown) => Promise<{ id: string } | null>;
      } | undefined;
      const activeDuplicate = await runDelegate?.findFirst?.({
        where: {
          userId,
          canvasId: canvas.id,
          status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] },
          targetNodeId: input.targetNodeId ?? null,
          targetGroupId: input.targetGroupId ?? null,
          ...(input.targetNodeId ? { mode: { in: ['NODE', 'THROUGH'] } } : { mode: input.mode }),
        },
        select: { id: true },
        orderBy: { createdAt: 'desc' },
      });
      if (activeDuplicate) {
        throw new DomainError(
          'RUN_ALREADY_ACTIVE',
          input.targetNodeId ? '该节点已有任务在运行或排队，请等待完成后再生成' : input.mode === 'GROUP' ? '该分组已有任务在运行或排队' : '画布已有整图任务在运行或排队',
          HttpStatus.CONFLICT,
          { runId: activeDuplicate.id },
        );
      }
    }
    const unresolvedSubmission = await this.prisma.run.findFirst({
      where: { userId, canvasId: canvas.id, nodeRuns: { some: {
        nodeId: { in: selectedIds }, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION',
      } } },
      select: { id: true },
    });
    if (unresolvedSubmission) throw new DomainError('RUN_RETRY_REQUIRES_REVIEW', '所选节点有提交结果待确认，请在画布节点上放弃本次提交，或核实提交后再运行。', HttpStatus.CONFLICT, { runId: unresolvedSubmission.id });
    const reusableIds = input.mode === 'ALL' || input.mode === 'GROUP'
      ? selectedIds
      : input.targetNodeId && ['NODE', 'THROUGH'].includes(input.mode)
        ? selectNodeIds(parsed.data, 'THROUGH', input.targetNodeId).filter((nodeId) => nodeId !== input.targetNodeId)
        : [];
    selectedIds = uniq([...selectedIds, ...reusableIds.filter(id => {
      const node = parsed.data.nodes.find(item => item.id === id);
      return node?.type === 'asset.reference' || node?.type === 'input.text';
    })]);
    const latestCandidates = reusableIds.length ? await this.prisma.nodeRun.findMany({
      where: {
        nodeId: { in: reusableIds },
        run: { userId, projectId: input.projectId, canvasId: canvas.id },
      },
      include: { artifacts: true, run: { select: { status: true } } },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      distinct: ['nodeId'],
    }) : [];
    const latestCandidateIds = new Set<string>();
    const cachedByNode = new Map<string, ReusableNodeResult>();
    const activeByNode = new Map<string, ActiveNodeResult>();
    for (const candidate of latestCandidates) {
      if (latestCandidateIds.has(candidate.nodeId)) continue;
      latestCandidateIds.add(candidate.nodeId);
      // Static references and derived frames must resolve the current selection.
      // Reusing their old output can silently feed an earlier take to the next shot.
      const sourceNode = parsed.data.nodes.find(node => node.id === candidate.nodeId);
      if (sourceNode?.type === 'asset.reference' || sourceNode?.type === 'input.text') continue;
      if (activeNodeRunStatuses.has(candidate.status) && activeRunStatuses.has(candidate.run?.status)) {
        activeByNode.set(candidate.nodeId, { nodeId: candidate.nodeId, nodeRunId: candidate.id });
        continue;
      }
      if (candidate.status !== 'SUCCEEDED' || candidate.output === null) continue;
      cachedByNode.set(candidate.nodeId, {
        nodeId: candidate.nodeId,
        input: candidate.input,
        output: candidate.output,
        startedAt: candidate.startedAt,
        finishedAt: candidate.finishedAt,
        artifacts: candidate.artifacts,
      });
    }
    for (const nodeId of reusableIds) {
      if (latestCandidateIds.has(nodeId)) continue;
      const sourceNode = parsed.data.nodes.find((node) => node.id === nodeId);
      if (sourceNode?.type === 'asset.reference' || sourceNode?.type === 'input.text') continue;
      const snapshot = sourceNode?.resultSnapshot;
      if (!snapshot) continue;
      const capturedAt = new Date(snapshot.capturedAt);
      cachedByNode.set(nodeId, {
        nodeId,
        input: null,
        output: snapshot.output as Prisma.JsonValue,
        startedAt: Number.isNaN(capturedAt.valueOf()) ? null : capturedAt,
        finishedAt: Number.isNaN(capturedAt.valueOf()) ? null : capturedAt,
        artifacts: snapshot.artifacts.map((artifact) => ({
          assetId: artifact.assetId,
          kind: artifact.kind,
          name: artifact.name,
          mimeType: artifact.mimeType,
          textContent: artifact.textContent,
          jsonContent: artifact.jsonContent as Prisma.JsonValue | null,
        })),
      });
    }
    const scheduledIds = new Set(selectedIds.filter((nodeId) => !cachedByNode.has(nodeId) && !activeByNode.has(nodeId)));
    type TextCanvasNode = Extract<CanvasNode, { type: 'generate.text' | 'skill.prompt' }>;
    const selectedTextNodes = parsed.data.nodes.filter((node): node is TextCanvasNode => scheduledIds.has(node.id)
      && !node.disabled
      && (node.type === 'generate.text' || node.type === 'skill.prompt'));
    const unconfiguredTextNode = selectedTextNodes.find((node) => !node.config.textProviderConfigId || !(node.config.textModelId ?? node.config.model));
    if (unconfiguredTextNode) {
      throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', `节点“${unconfiguredTextNode.name}”尚未选择生文服务和模型`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const textConfigIds = uniq(selectedTextNodes.map((node) => node.config.textProviderConfigId).filter((id): id is string => Boolean(id)));
    const textConfigs = textConfigIds.length ? await this.prisma.textProviderConfig.findMany({
      where: { id: { in: textConfigIds }, userId },
      select: { id: true, name: true, kind: true, baseUrl: true, discoveredModels: true, manualModels: true },
    }) : [];
    if (textConfigs.length !== textConfigIds.length) throw new DomainError('TEXT_PROVIDER_CONFIG_NOT_FOUND', '生文节点引用的配置不存在或不属于当前用户', HttpStatus.UNPROCESSABLE_ENTITY);
    const textConfigsById = new Map(textConfigs.map((config) => [config.id, config]));
    const unavailableTextModel = selectedTextNodes.find((node) => {
      const config = textConfigsById.get(node.config.textProviderConfigId!);
      const selectedModel = node.config.textModelId ?? node.config.model;
      const models = [...this.jsonStringArray(config?.discoveredModels), ...this.jsonStringArray(config?.manualModels)];
      return !selectedModel || !models.includes(selectedModel);
    });
    if (unavailableTextModel) {
      throw new DomainError('TEXT_PROVIDER_MODEL_UNAVAILABLE', `节点“${unavailableTextModel.name}”选择的生文模型当前不可用`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const textProviderConfigSnapshots = Object.fromEntries(textConfigs.map((config) => [config.id, {
      id: config.id,
      name: config.name,
      kind: config.kind,
      baseUrl: config.baseUrl,
    }]));
    const selectedVideoNodes = parsed.data.nodes.filter((node): node is Extract<CanvasNode, { type: 'generate.video' }> => scheduledIds.has(node.id) && node.type === 'generate.video');
    const acknowledgedH3Warnings: Array<{ nodeId: string; code: string; message: string }> = [];
    const pendingH3Warnings: Array<H3PreflightIssue & { nodeId: string; nodeName: string }> = [];
    for (const node of selectedVideoNodes.filter(isManagedH3Node)) {
      const result = preflightH3CanvasNode(executionGraph, node.id);
      for (const issue of result.warnings) pendingH3Warnings.push({ ...issue, nodeId: node.id, nodeName: node.name });
      const target = executionGraph.nodes.find(item => item.id === node.id);
      if (target?.type === 'generate.video') {
        target.config.prompt = result.compiledPrompt;
        if (target.config.content) target.config.content = { ...target.config.content, template: result.compiledPrompt, html: '' };
      }
    }
    // H3 prompt, reference and timing checks only advise. They are listed once for
    // the operator's confirmation and then frozen into the run.
    if (pendingH3Warnings.length) {
      if (!input.acknowledgeH3Warnings) {
        throw new DomainError(
          'H3_PREFLIGHT_WARNING_CONFIRMATION_REQUIRED',
          `${pendingH3Warnings.map(issue => `镜头“${issue.nodeName}”：${issue.message}`).join('；')}（确认后可继续生成）`,
          HttpStatus.CONFLICT,
          { warnings: pendingH3Warnings },
        );
      }
      acknowledgedH3Warnings.push(...pendingH3Warnings.map(issue => ({ nodeId: issue.nodeId, code: issue.code, message: issue.message })));
    }
    const unconfiguredComfyNode = selectedVideoNodes.find((node) => node.config.provider === 'comfyui' && (!node.config.comfyUiConfigId || node.config.comfyUiConfigId === 'unconfigured'));
    if (unconfiguredComfyNode) {
      throw new DomainError('COMFYUI_CONFIG_NOT_FOUND', `节点“${unconfiguredComfyNode.name}”尚未选择 ComfyUI 配置`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const autoDlNodes = selectedVideoNodes.filter((node) => node.config.provider === 'autodl');
    const autoDlConfig = autoDlNodes.length ? await this.prisma.autoDlConfig.findUnique({
      where: { userId }, select: { id: true, enabled: true, apiTokenHint: true },
    }) : null;
    if (autoDlNodes.length && (!autoDlConfig || !autoDlConfig.enabled)) {
      throw new DomainError('AUTODL_NOT_CONFIGURED', autoDlConfig ? 'AutoDL 已停用，请先在系统设置中启用' : '尚未配置 AutoDL Token', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    for (const autoDlNode of autoDlNodes) {
      const capability = AUTO_DL_MODEL_CAPABILITIES[autoDlNode.config.autoDlModel ?? AUTO_DL_DEFAULT_MODEL];
      if (!capability.resolutions.includes(autoDlNode.config.resolution as AutoDlModelCapability['resolutions'][number])) {
        throw new DomainError('AUTODL_RESOLUTION_UNSUPPORTED', `节点“${autoDlNode.name}”所选模型不支持 ${autoDlNode.config.resolution}`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (!capability.aspectRatios.includes(autoDlNode.config.aspectRatio as '16:9' | '9:16' | '1:1')) {
        throw new DomainError('AUTODL_ASPECT_RATIO_UNSUPPORTED', `节点“${autoDlNode.name}”所选模型不支持 ${autoDlNode.config.aspectRatio} 画幅`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      if (autoDlNode.config.durationSeconds < capability.minDurationSeconds || autoDlNode.config.durationSeconds > capability.maxDurationSeconds) {
        throw new DomainError('AUTODL_DURATION_UNSUPPORTED', `节点“${autoDlNode.name}”所选模型支持 ${capability.minDurationSeconds}–${capability.maxDurationSeconds} 秒`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
      const compiledNode = executionGraph.nodes.find((node) => node.id === autoDlNode.id);
      if (compiledNode?.type !== 'generate.video' || !compiledNode.config.prompt.trim()) {
        throw new DomainError('AUTODL_PROMPT_REQUIRED', `节点“${autoDlNode.name}”必须填写视频提示词`, HttpStatus.UNPROCESSABLE_ENTITY);
      }
    }
    const comfyConfigIds = uniq(selectedVideoNodes
      .filter((node) => node.config.provider === 'comfyui')
      .map((node) => node.config.comfyUiConfigId)
      .filter((id): id is string => Boolean(id && id !== 'unconfigured')));
    const comfyConfigs = comfyConfigIds.length ? await this.prisma.comfyUiConfig.findMany({
      where: { id: { in: comfyConfigIds }, userId },
      select: { id: true, name: true, serverUrl: true, workflow: true },
    }) : [];
    if (comfyConfigs.length !== comfyConfigIds.length) throw new DomainError('COMFYUI_CONFIG_NOT_FOUND', '视频节点引用的 ComfyUI 配置不存在或不属于当前用户');
    const comfyUiConfigSnapshots = Object.fromEntries(comfyConfigs.map((config) => [config.id, {
      id: config.id,
      name: config.name,
      serverUrl: config.serverUrl,
      workflow: config.workflow,
      template: compileComfyUiWorkflowTemplate(config.workflow as Record<string, unknown>),
    }]));
    const replayVideoNodes = selectedVideoNodes.filter((node) => node.config.provider === 'comfyui' && node.config.comfyUiMode === 'replay');
    const missingReplaySource = replayVideoNodes.find((node) => !node.config.replaySourceAssetId);
    if (missingReplaySource) {
      throw new DomainError('COMFYUI_REPLAY_SOURCE_REQUIRED', `节点“${missingReplaySource.name}”尚未选择要高清复现的抽卡结果`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const replayAssetIds = uniq(replayVideoNodes.map((node) => node.config.replaySourceAssetId!));
    const replayAssets = replayAssetIds.length ? await this.prisma.asset.findMany({
      where: { id: { in: replayAssetIds }, userId, kind: 'VIDEO', status: 'READY', deletedAt: null },
      select: { id: true, metadata: true },
    }) : [];
    if (replayAssets.length !== replayAssetIds.length) {
      throw new DomainError('COMFYUI_REPLAY_SOURCE_UNAVAILABLE', '所选抽卡视频不存在、已删除或尚未就绪', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const comfyUiReplaySeeds: Record<string, ComfyUiSeedValue[]> = {};
    for (const asset of replayAssets) {
      const parsedMetadata = comfyUiVideoAssetMetadataSchema.safeParse(asset.metadata);
      if (!parsedMetadata.success || parsedMetadata.data.comfyUiGeneration.seeds.length === 0) {
        throw new DomainError('COMFYUI_REPLAY_SEED_UNAVAILABLE', '所选视频没有可复用的 ComfyUI 随机种，请先重新抽卡', HttpStatus.UNPROCESSABLE_ENTITY, { assetId: asset.id });
      }
      comfyUiReplaySeeds[asset.id] = parsedMetadata.data.comfyUiGeneration.seeds;
    }
    const selectedOrDependency = new Set([...selectedIds, ...reusableIds]);
    const references = this.assetReferences(parsed.data).filter((reference) => selectedOrDependency.has(reference.nodeId));
    const assetIds = uniq(references.map((reference) => reference.assetId));
    const readyAssets = assetIds.length
      ? await this.prisma.asset.findMany({ where: { id: { in: assetIds }, userId, status: 'READY', deletedAt: null }, select: { id: true, kind: true } })
      : [];
    if (readyAssets.length !== assetIds.length) throw new DomainError('INVALID_ASSET_REFERENCE', '运行引用了不存在或未就绪的素材');
    const readyAssetKinds = new Map(readyAssets.flatMap((asset) => {
      const kind = prismaAssetKinds[asset.kind];
      return kind ? [[asset.id, kind] as const] : [];
    }));
    this.assertComfyUiInputLimits(parsed.data, selectedVideoNodes, comfyUiConfigSnapshots, readyAssetKinds, undefined, new Set(reusableIds));

    const run = await this.prisma.$transaction(async (transaction) => {
      const version = await transaction.canvasVersion.upsert({
        where: { canvasId_version: { canvasId: canvas.id, version: canvas.revision } },
        update: {},
        create: {
          canvasId: canvas.id,
          version: canvas.revision,
          graph: parsed.data as Prisma.InputJsonValue,
          productionContext: sceneContext as Prisma.InputJsonValue,
        },
      });
      const reusedAssetIds = uniq([...cachedByNode.values()].flatMap((cached) => [
        ...outputAssetIds(cached.output),
        ...cached.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []),
      ]));
      if (reusedAssetIds.length) {
        const reusableAssets = await transaction.asset.findMany({
          where: { id: { in: reusedAssetIds }, userId, status: 'READY', deletedAt: null },
          select: { id: true, kind: true },
        });
        if (reusableAssets.length !== reusedAssetIds.length) {
          const available = new Set(reusableAssets.map((asset) => asset.id));
          throw new DomainError('UPSTREAM_OUTPUT_UNAVAILABLE', '上游产物不可用，请重新运行对应节点', HttpStatus.UNPROCESSABLE_ENTITY, {
            assetIds: reusedAssetIds.filter((assetId) => !available.has(assetId)),
          });
        }
        const reusableAssetKinds = new Map(readyAssetKinds);
        for (const asset of reusableAssets) {
          const kind = prismaAssetKinds[asset.kind];
          if (kind) reusableAssetKinds.set(asset.id, kind);
        }
        this.assertComfyUiInputLimits(parsed.data, selectedVideoNodes, comfyUiConfigSnapshots, reusableAssetKinds, cachedByNode);
      }
      const executionIds = new Set([...selectedIds.filter((nodeId) => !activeByNode.has(nodeId)), ...cachedByNode.keys()]);
      const upstreamRunDependencies = [...activeByNode.values()];
      const created = await transaction.run.create({
        data: {
          userId,
          projectId: input.projectId,
          canvasId: canvas.id,
          canvasVersionId: version.id,
          batchId: batchId ?? null,
          mode: input.mode,
          targetNodeId: input.targetNodeId ?? null,
          targetGroupId: input.targetGroupId ?? null,
          progress: 0,
          ...(input.variables ? { variables: input.variables as Prisma.InputJsonValue } : {}),
          inputSnapshot: {
            graph: executionGraph,
            rawGraph: parsed.data,
            variables: input.variables ?? {},
            comfyUiConfigs: comfyUiConfigSnapshots,
            comfyUiReplaySeeds,
            ...(acknowledgedH3Warnings.length ? { acknowledgedH3Warnings } : {}),
            ...(upstreamRunDependencies.length ? { upstreamRunDependencies } : {}),
            ...(autoDlConfig ? { autoDlConfig: { id: autoDlConfig.id, apiTokenHint: autoDlConfig.apiTokenHint } } : {}),
            textProviderConfigs: textProviderConfigSnapshots,
          } as unknown as Prisma.InputJsonValue,
          nodeRuns: {
            create: parsed.data.nodes.filter((node) => executionIds.has(node.id)).map((node) => {
              const cached = cachedByNode.get(node.id);
              if (!cached) return { nodeId: node.id, nodeType: node.type };
              return {
                nodeId: node.id,
                nodeType: node.type,
                status: 'SUCCEEDED' as const,
                provider: 'cache',
                ...(cached.input === null ? {} : { input: cached.input as Prisma.InputJsonValue }),
                output: cached.output as Prisma.InputJsonValue,
                startedAt: cached.startedAt ?? cached.finishedAt ?? new Date(),
                finishedAt: cached.finishedAt ?? new Date(),
              };
            }),
          },
        },
        include: { nodeRuns: { select: { id: true, nodeId: true } } },
      });
      const createdNodeRunIds = new Map(created.nodeRuns.map((nodeRun) => [nodeRun.nodeId, nodeRun.id]));
      const reusedArtifacts = [...cachedByNode.values()].flatMap((cached) => cached.artifacts.map((artifact) => ({
        runId: created.id,
        nodeRunId: createdNodeRunIds.get(cached.nodeId)!,
        assetId: artifact.assetId,
        kind: artifact.kind,
        name: artifact.name,
        mimeType: artifact.mimeType,
        textContent: artifact.textContent,
        jsonContent: artifact.jsonContent === null ? Prisma.JsonNull : artifact.jsonContent as Prisma.InputJsonValue,
      })));
      if (reusedArtifacts.length) await transaction.artifact.createMany({ data: reusedArtifacts });
      if (references.length) {
        await transaction.assetReference.createMany({
          data: references.flatMap((reference) => [
            { ...reference, canvasVersionId: version.id },
            { ...reference, runId: created.id },
          ]),
        });
      }
      const inputReferenceKeys = new Set(references.map((reference) => `${reference.nodeId}\u0000${reference.assetId}`));
      const reusedAssetReferences = [...cachedByNode.values()].flatMap((cached) => uniq([
        ...outputAssetIds(cached.output),
        ...cached.artifacts.flatMap((artifact) => artifact.assetId ? [artifact.assetId] : []),
      ]).filter((assetId) => !inputReferenceKeys.has(`${cached.nodeId}\u0000${assetId}`))
        .map((assetId) => ({ assetId, runId: created.id, nodeId: cached.nodeId })));
      if (reusedAssetReferences.length) await transaction.assetReference.createMany({ data: reusedAssetReferences });
      return created;
    });
    return this.toDto(run);
  }

  async createBatch(userId: string, input: { projectId: string; canvasId?: string | undefined; variables: Array<Record<string, unknown>> }) {
    if (!input.variables.length || input.variables.length > 100) throw new DomainError('INVALID_BATCH_SIZE', '批量运行数量应为 1 到 100');
    const canvas = await this.prisma.canvas.findFirst({
      where: { projectId: input.projectId, deletedAt: null, ...(input.canvasId ? { id: input.canvasId } : {}), project: { userId, deletedAt: null } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '场景不存在', HttpStatus.NOT_FOUND);
    const batch = await this.prisma.batch.create({
      data: { userId, projectId: input.projectId, canvasId: canvas.id, variables: input.variables as Prisma.InputJsonValue },
    });
    try {
      const runs = [];
      for (const variables of input.variables) {
        runs.push(await this.create(userId, { projectId: input.projectId, canvasId: canvas.id, mode: 'BATCH', variables }, batch.id));
      }
      return { id: batch.id, status: batch.status, runs };
    } catch (error) {
      await this.prisma.batch.update({ where: { id: batch.id }, data: { status: 'FAILED' } });
      throw error;
    }
  }

  async list(userId: string, projectId?: string, canvasId?: string) {
    const runs = await this.prisma.run.findMany({
      where: { userId, ...(projectId ? { projectId } : {}), ...(canvasId ? { canvasId } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return runs.map((run) => this.toDto(run));
  }

  async listNodeRuntimes(userId: string, canvasId: string) {
    const generated = await this.prisma.asset.findMany({
      where: { userId, status: 'READY', deletedAt: null, kind: { in: ['IMAGE', 'VIDEO'] }, sourceNodeRun: { run: { canvasId, userId } } },
      select: { id: true, sourceNodeRun: { select: { nodeId: true } } },
      orderBy: { createdAt: 'desc' }, take: 5000,
    });
    const candidatesByNode = new Map<string, string[]>();
    for (const asset of generated.reverse()) {
      if (!asset.sourceNodeRun) continue;
      const ids = candidatesByNode.get(asset.sourceNodeRun.nodeId) ?? [];
      if (!ids.includes(asset.id)) ids.push(asset.id);
      candidatesByNode.set(asset.sourceNodeRun.nodeId, ids);
    }
    return Promise.all((await this.latestNodeRuns(userId, canvasId)).map(async (nodeRun) => ({
      id: nodeRun.id,
      runId: nodeRun.runId,
      nodeId: nodeRun.nodeId,
      nodeType: nodeRun.nodeType,
      status: nodeRun.status,
      attempt: nodeRun.attempt,
      provider: nodeRun.provider,
      providerTaskId: nodeRun.providerTaskId,
      input: nodeRun.input,
      output: publicNodeOutput(nodeRun.output),
      errorCategory: nodeRun.errorCategory,
      errorMessage: nodeRun.errorMessage,
      diagnostic: resolveRunDiagnostic(nodeRun.errorCategory, nodeRun.errorMessage),
      mediaProgress: mediaDrawProgress(nodeRun.nodeType, nodeRun.status, nodeRun.input, nodeRun.output),
      startedAt: nodeRun.startedAt?.toISOString() ?? null,
      finishedAt: nodeRun.finishedAt?.toISOString() ?? null,
      updatedAt: nodeRun.updatedAt.toISOString(),
      artifacts: await Promise.all(nodeRun.artifacts.map(async (artifact) => {
        let url: string | undefined;
        if (artifact.assetId) {
          try { url = (await this.assets.createAccessUrl(userId, artifact.assetId)).url; } catch { /* preserve runtime metadata if storage is unavailable */ }
        }
        return {
          id: artifact.id,
          nodeRunId: artifact.nodeRunId,
          assetId: artifact.assetId,
          kind: artifact.kind,
          name: artifact.name,
          mimeType: artifact.mimeType,
          textContent: artifact.textContent,
          jsonContent: artifact.jsonContent,
          ...(url ? { url } : {}),
          createdAt: artifact.createdAt.toISOString(),
        };
      })),
      candidateAssetIds: candidatesByNode.get(nodeRun.nodeId) ?? [],
    })));
  }

  async candidateProvenance(userId: string, assetId: string): Promise<CandidateProvenanceDto> {
    const asset = await this.prisma.asset.findFirst({
      where: { id: assetId, userId, kind: 'VIDEO', status: 'READY', deletedAt: null },
      select: { id: true, metadata: true, sourceNodeRun: { select: { id: true, input: true, run: { select: { userId: true } } } } },
    });
    if (!asset) throw new DomainError('ASSET_NOT_FOUND', '视频候选不存在', HttpStatus.NOT_FOUND);
    const source = asset.sourceNodeRun?.run.userId === userId ? asset.sourceNodeRun : null;
    const frozen = jsonRecord(jsonRecord(asset.metadata)?.generationInputSnapshot) ?? jsonRecord(jsonRecord(source?.input)?.generationInputSnapshot);
    // Expose only the submission manifest, never provider credentials or mutable canvas configuration.
    const generationInputSnapshot = frozen ? Object.fromEntries([
      'version', 'compilerVersion', 'shot', 'providerPrompt', 'model', 'resolution', 'durationSeconds',
      'references', 'mediaAssetIds', 'audioSlice', 'promptAudit', 'inputHash',
    ].filter((key) => key in frozen).map((key) => [key, frozen[key]])) : null;
    const result: CandidateProvenanceDto = { assetId, nodeRunId: source?.id ?? null, generationInputSnapshot, audioPreview: null, audioUnavailableReason: '此候选没有冻结的原曲切片，无法进行对口型审片' };
    const slice = jsonRecord(frozen?.audioSlice);
    const submittedAudio = jsonRecord(frozen?.mediaAssetIds)?.audio;
    const startMs = nonnegativeInteger(slice?.startMs);
    const endMs = positiveInteger(slice?.endMs);
    if (!slice || typeof slice.derivedAssetId !== 'string' || typeof slice.assetId !== 'string'
      || startMs === null || endMs === null || endMs <= startMs
      || !Array.isArray(submittedAudio) || !submittedAudio.includes(slice.derivedAssetId)) return result;
    try {
      const derived = await this.prisma.asset.findFirst({
        where: { id: slice.derivedAssetId, userId, kind: 'AUDIO', status: 'READY', deletedAt: null }, select: { id: true },
      });
      if (!derived) return { ...result, audioUnavailableReason: '此候选提交的原曲切片已不可用' };
      const access = await this.assets.createAccessUrl(userId, derived.id);
      return { ...result, audioUnavailableReason: null, audioPreview: {
        assetId: derived.id, url: access.url, sourceAssetId: slice.assetId,
        sourceStartMs: startMs, sourceEndMs: endMs, durationMs: endMs - startMs,
      } };
    } catch { return { ...result, audioUnavailableReason: '此候选提交的原曲切片暂时无法播放，请稍后重试' }; }
  }

  async prepareCanvasArtifactArchive(userId: string, canvasId: string): Promise<PreparedCanvasArtifactArchive> {
    const canvas = await this.prisma.canvas.findFirst({
      where: { id: canvasId, deletedAt: null, project: { userId, deletedAt: null } },
      select: { name: true, graph: true },
    });
    if (!canvas) throw new DomainError('CANVAS_NOT_FOUND', '画布不存在', HttpStatus.NOT_FOUND);
    const graph = canvasGraphSchema.safeParse(canvas.graph);
    if (!graph.success) throw new DomainError('INVALID_CANVAS', '画布数据不合法', HttpStatus.UNPROCESSABLE_ENTITY, graph.error.flatten());

    const latestByNode = new Map((await this.latestNodeRuns(userId, canvasId)).map((nodeRun) => [nodeRun.nodeId, nodeRun]));
    const usedArchivePaths = new Set<string>();
    const seenAssetIds = new Set<string>();
    const entries: CanvasArchiveEntry[] = [];
    for (const [index, node] of graph.data.nodes.entries()) {
      const runtime = latestByNode.get(node.id);
      const artifacts: CanvasArchiveArtifact[] = runtime?.artifacts.length
        ? runtime.artifacts
        : node.resultSnapshot?.artifacts ?? [];
      const folder = `${String(index + 1).padStart(2, '0')}-${safeArchiveName(node.name, `节点-${index + 1}`)}`;
      for (const artifact of artifacts) {
        if (artifact.assetId) {
          if (seenAssetIds.has(artifact.assetId)) continue;
          seenAssetIds.add(artifact.assetId);
          entries.push({
            archivePath: uniqueArchivePath(folder, artifactFileName(artifact), usedArchivePaths),
            assetId: artifact.assetId,
          });
          continue;
        }
        const content = artifact.textContent !== null
          ? Buffer.from(artifact.textContent, 'utf8')
          : artifact.jsonContent !== null
            ? Buffer.from(`${JSON.stringify(artifact.jsonContent, null, 2) ?? 'null'}\n`, 'utf8')
            : undefined;
        if (!content) continue;
        entries.push({
          archivePath: uniqueArchivePath(folder, artifactFileName(artifact), usedArchivePaths),
          content,
        });
      }
    }
    if (!entries.length) throw new DomainError('CANVAS_ARTIFACTS_EMPTY', '当前画布暂无可下载产物', HttpStatus.NOT_FOUND);

    const temporaryDirectory = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'uvb-canvas-archive-'));
    const resolvedTemporaryDirectory = path.resolve(temporaryDirectory);
    try {
      const assetIds = entries.flatMap((entry) => entry.assetId ? [entry.assetId] : []);
      const materialized = assetIds.length ? await this.assets.materializeReadyAssets(userId, assetIds, temporaryDirectory) : [];
      const materializedById = new Map(materialized.map((asset) => [asset.id, asset.filePath]));
      let consumed = false;
      return {
        fileName: `${safeArchiveName(canvas.name, '画布')}-全部产物-${archiveTimestamp()}.zip`,
        writeTo: async (destination) => {
          if (consumed) throw new Error('CANVAS_ARTIFACT_ARCHIVE_ALREADY_CONSUMED');
          consumed = true;
          const archive = new ZipArchive({ zlib: { level: 6 } });
          archive.on('warning', (error) => archive.destroy(error));
          const streaming = pipeline(archive, destination);
          try {
            for (const entry of entries) {
              if (entry.assetId) archive.file(materializedById.get(entry.assetId)!, { name: entry.archivePath });
              else archive.append(entry.content!, { name: entry.archivePath });
            }
            await Promise.all([archive.finalize(), streaming]);
          } finally {
            const checked = path.resolve(temporaryDirectory);
            if (checked === resolvedTemporaryDirectory && checked.startsWith(`${path.resolve(os.tmpdir())}${path.sep}`)) {
              await fsPromises.rm(checked, { recursive: true, force: true });
            }
          }
        },
      };
    } catch (error) {
      const checked = path.resolve(temporaryDirectory);
      if (checked === resolvedTemporaryDirectory && checked.startsWith(`${path.resolve(os.tmpdir())}${path.sep}`)) {
        await fsPromises.rm(checked, { recursive: true, force: true });
      }
      throw error;
    }
  }

  async listBatches(userId: string, projectId?: string, canvasId?: string) {
    return this.prisma.batch.findMany({
      where: { userId, ...(projectId ? { projectId } : {}), ...(canvasId ? { canvasId } : {}) },
      include: { _count: { select: { runs: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async pauseBatch(userId: string, batchId: string) {
    await this.requireBatch(userId, batchId);
    await this.prisma.$transaction([
      this.prisma.batch.update({ where: { id: batchId }, data: { status: 'PAUSED' } }),
      this.prisma.run.updateMany({ where: { batchId, userId, status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'PAUSED' } }),
    ]);
    return this.prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
  }

  async resumeBatch(userId: string, batchId: string) {
    await this.requireBatch(userId, batchId);
    await this.prisma.$transaction([
      this.prisma.batch.update({ where: { id: batchId }, data: { status: 'QUEUED' } }),
      this.prisma.run.updateMany({ where: { batchId, userId, status: 'PAUSED' }, data: { status: 'QUEUED', stopScheduling: false, workerId: null, heartbeatAt: null } }),
    ]);
    return this.prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
  }

  async cancelBatch(userId: string, batchId: string) {
    await this.requireBatch(userId, batchId);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.batch.update({ where: { id: batchId }, data: { status: 'CANCELLED' } }),
      this.prisma.run.updateMany({ where: { batchId, userId, status: { in: ['QUEUED', 'PAUSED'] } }, data: { status: 'CANCELLED', cancelRequestedAt: now, finishedAt: now } }),
      this.prisma.run.updateMany({ where: { batchId, userId, status: 'RUNNING' }, data: { cancelRequestedAt: now } }),
    ]);
    return this.prisma.batch.findUniqueOrThrow({ where: { id: batchId } });
  }

  async detail(userId: string, runId: string) {
    const run = await this.prisma.run.findFirst({
      where: { id: runId, userId },
      include: { nodeRuns: { orderBy: [{ attempt: 'asc' }, { createdAt: 'asc' }] }, artifacts: { orderBy: { createdAt: 'asc' } } },
    });
    if (!run) throw new DomainError('RUN_NOT_FOUND', '运行不存在', HttpStatus.NOT_FOUND);
    const artifacts = await Promise.all(run.artifacts.map(async (artifact) => {
      let url: string | undefined;
      if (artifact.assetId) {
        try { url = (await this.assets.createAccessUrl(userId, artifact.assetId)).url; } catch { /* metadata and diagnostics remain available */ }
      }
      return {
        id: artifact.id,
        nodeRunId: artifact.nodeRunId,
        assetId: artifact.assetId,
        kind: artifact.kind,
        name: artifact.name,
        mimeType: artifact.mimeType,
        textContent: artifact.textContent,
        jsonContent: artifact.jsonContent,
        ...(url ? { url } : {}),
        createdAt: artifact.createdAt.toISOString(),
      };
    }));
    return {
      ...this.toDto(run),
      nodeRuns: run.nodeRuns.map((nodeRun) => ({
        id: nodeRun.id,
        runId: nodeRun.runId,
        nodeId: nodeRun.nodeId,
        nodeType: nodeRun.nodeType,
        status: nodeRun.status,
        attempt: nodeRun.attempt,
        provider: nodeRun.provider,
        providerTaskId: nodeRun.providerTaskId,
        input: nodeRun.input,
        output: publicNodeOutput(nodeRun.output),
        errorCategory: nodeRun.errorCategory,
        errorMessage: nodeRun.errorMessage,
        diagnostic: resolveRunDiagnostic(nodeRun.errorCategory, nodeRun.errorMessage),
        mediaProgress: mediaDrawProgress(nodeRun.nodeType, nodeRun.status, nodeRun.input, nodeRun.output),
        startedAt: nodeRun.startedAt?.toISOString() ?? null,
        finishedAt: nodeRun.finishedAt?.toISOString() ?? null,
        updatedAt: nodeRun.updatedAt.toISOString(),
      })),
      artifacts,
    };
  }

  async stopScheduling(userId: string, runId: string) {
    await this.prisma.$transaction(async (transaction) => {
      // This row write serializes with the worker's submission reservation.
      const updated = await transaction.run.updateMany({
        where: { id: runId, userId, status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] } },
        data: { stopScheduling: true },
      });
      if (!updated.count) throw new DomainError('RUN_NOT_PAUSABLE', '当前运行无法停止后续提交', HttpStatus.CONFLICT);
      const current = await transaction.run.findUniqueOrThrow({ where: { id: runId }, select: { status: true, attempt: true } });
      if (current.status !== 'QUEUED') return;
      const inFlight = await transaction.nodeRun.count({ where: { runId, attempt: current.attempt,
        OR: [{ status: { in: ['SUBMITTING', 'NEEDS_REVIEW'] } }, { status: { in: ['WAITING', 'RUNNING'] }, providerTaskId: { not: null } }],
      } });
      if (!inFlight) await transaction.run.update({ where: { id: runId }, data: { status: 'PAUSED', workerId: null, heartbeatAt: null } });
    });
    return this.detail(userId, runId);
  }

  async pause(userId: string, runId: string) {
    const result = await this.prisma.run.updateMany({ where: { id: runId, userId, status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'PAUSED' } });
    if (!result.count) throw new DomainError('RUN_NOT_PAUSABLE', '当前运行无法暂停', HttpStatus.CONFLICT);
    return this.detail(userId, runId);
  }

  async resume(userId: string, runId: string) {
    const result = await this.prisma.run.updateMany({
      where: { id: runId, userId, status: 'PAUSED' },
      data: { status: 'QUEUED', stopScheduling: false, workerId: null, heartbeatAt: null },
    });
    if (!result.count) throw new DomainError('RUN_NOT_RESUMABLE', '当前运行无法恢复', HttpStatus.CONFLICT);
    return this.detail(userId, runId);
  }

  async cancel(userId: string, runId: string) {
    const run = await this.requireRun(userId, runId);
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(run.status)) throw new DomainError('RUN_NOT_CANCELLABLE', '当前运行无法取消', HttpStatus.CONFLICT);
    await this.prisma.run.update({
      where: { id: run.id },
      data: run.status === 'RUNNING' ? { cancelRequestedAt: new Date() } : { status: 'CANCELLED', cancelRequestedAt: new Date(), finishedAt: new Date() },
    });
    return this.detail(userId, runId);
  }

  async confirmSubmissionNotCreated(userId: string, runId: string, nodeRunId: string, rawInput: ConfirmSubmissionNotCreatedInput) {
    const input = confirmSubmissionNotCreatedInputSchema.parse(rawInput);
    const confirmedAt = new Date();
    await this.prisma.$transaction(async (transaction) => {
      // Serialize confirmation with retry/cancellation. Confirmation never queues work.
      const claim = await transaction.run.updateMany({
        where: { id: runId, userId, attempt: input.attempt, status: 'NEEDS_REVIEW' },
        data: { updatedAt: confirmedAt },
      });
      if (claim.count !== 1) throw new DomainError('SUBMISSION_REVIEW_STALE', '运行状态已变化或无权核实，请刷新后检查当前任务。', HttpStatus.CONFLICT);
      const nodeRun = await transaction.nodeRun.findFirst({
        where: { id: nodeRunId, runId, attempt: input.attempt, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', providerTaskId: null },
        select: { id: true, nodeId: true, provider: true, errorCategory: true, errorMessage: true, startedAt: true, finishedAt: true },
      });
      if (!nodeRun) throw new DomainError('SUBMISSION_REVIEW_NOT_ALLOWED', '只能核实本轮尚无服务商任务号的结果不明提交；已有任务号时应先回收原任务。', HttpStatus.CONFLICT);
      const original = { status: 'NEEDS_REVIEW', errorCategory: nodeRun.errorCategory, errorMessage: nodeRun.errorMessage, providerTaskId: null, startedAt: nodeRun.startedAt?.toISOString() ?? null, finishedAt: nodeRun.finishedAt?.toISOString() ?? null };
      const message = '已人工确认服务商未创建本次任务；可显式继续未完成项。';
      const updated = await transaction.nodeRun.updateMany({
        where: { id: nodeRunId, runId, attempt: input.attempt, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', providerTaskId: null },
        data: { status: 'FAILED', errorCategory: 'PROVIDER_SUBMISSION_NOT_CREATED', errorMessage: message },
      });
      if (updated.count !== 1) throw new DomainError('SUBMISSION_REVIEW_STALE', '任务状态已变化，未保存核实；请刷新后重查。', HttpStatus.CONFLICT);
      await transaction.auditLog.create({ data: {
        userId, action: 'RUN_SUBMISSION_CONFIRMED_NOT_CREATED', entityType: 'NodeRun', entityId: nodeRunId,
        data: { runId, nodeId: nodeRun.nodeId, attempt: input.attempt, provider: nodeRun.provider, confirmedAt: confirmedAt.toISOString(), evidence: input.evidence,
          original },
      } });
      const remaining = await transaction.nodeRun.findFirst({
        where: { runId, attempt: input.attempt, status: 'NEEDS_REVIEW' },
        select: { errorCategory: true, errorMessage: true },
      });
      await transaction.run.update({ where: { id: runId }, data: {
        status: remaining ? 'NEEDS_REVIEW' : 'FAILED',
        errorCategory: remaining?.errorCategory ?? 'PROVIDER_SUBMISSION_NOT_CREATED', errorMessage: remaining?.errorMessage ?? message,
      } });
    });
    return this.detail(userId, runId);
  }

  async abandonSubmission(userId: string, runId: string, nodeRunId: string, rawInput: AbandonSubmissionInput) {
    const input = abandonSubmissionInputSchema.parse(rawInput);
    const abandonedAt = new Date();
    const category = 'PROVIDER_SUBMISSION_ABANDONED';
    const message = '已放弃本次提交，可修改节点后重新运行；服务商端任务可能仍在执行。';
    await this.prisma.$transaction(async transaction => {
      const run = await transaction.run.findFirst({ where: { id: runId, userId }, select: { status: true, attempt: true } });
      if (!run || run.attempt !== input.attempt || !['NEEDS_REVIEW', 'FAILED', 'CANCELLED'].includes(run.status)) {
        throw new DomainError('SUBMISSION_REVIEW_STALE', '本轮仍在运行、状态已变化或无权操作，请刷新后重试。', HttpStatus.CONFLICT);
      }
      const nodeRun = await transaction.nodeRun.findFirst({
        where: { id: nodeRunId, runId, attempt: input.attempt },
        select: { nodeId: true, status: true, provider: true, providerTaskId: true, errorCategory: true, errorMessage: true },
      });
      if (nodeRun?.status === 'CANCELLED' && nodeRun.errorCategory === category) return;
      if (!nodeRun || nodeRun.status !== 'NEEDS_REVIEW' || nodeRun.errorCategory !== 'AMBIGUOUS_SUBMISSION' || nodeRun.providerTaskId !== null) {
        throw new DomainError('SUBMISSION_REVIEW_NOT_ALLOWED', '只能放弃尚无任务号的待确认提交，请刷新后检查当前任务。', HttpStatus.CONFLICT);
      }
      const original = { status: nodeRun.status, errorCategory: nodeRun.errorCategory, errorMessage: nodeRun.errorMessage, providerTaskId: nodeRun.providerTaskId };
      const claim = await transaction.run.updateMany({
        where: { id: runId, userId, attempt: input.attempt, status: run.status }, data: { updatedAt: abandonedAt },
      });
      if (claim.count !== 1) throw new DomainError('SUBMISSION_REVIEW_STALE', '运行状态已变化，请刷新后重试。', HttpStatus.CONFLICT);
      const updated = await transaction.nodeRun.updateMany({
        where: { id: nodeRunId, runId, attempt: input.attempt, status: 'NEEDS_REVIEW', errorCategory: 'AMBIGUOUS_SUBMISSION', providerTaskId: null },
        data: { status: 'CANCELLED', errorCategory: category, errorMessage: message },
      });
      if (updated.count !== 1) throw new DomainError('SUBMISSION_REVIEW_STALE', '任务状态已变化，请刷新后重试。', HttpStatus.CONFLICT);
      await transaction.auditLog.create({ data: {
        userId, action: 'RUN_SUBMISSION_ABANDONED', entityType: 'NodeRun', entityId: nodeRunId,
        data: { runId, nodeId: nodeRun.nodeId, attempt: input.attempt, provider: nodeRun.provider, abandonedAt: abandonedAt.toISOString(),
          original },
      } });
      const remainingReview = await transaction.nodeRun.findFirst({ where: { runId, attempt: input.attempt, status: 'NEEDS_REVIEW' }, select: { errorCategory: true, errorMessage: true } });
      const remainingFailure = await transaction.nodeRun.findFirst({ where: { runId, attempt: input.attempt, status: 'FAILED' }, select: { errorCategory: true, errorMessage: true } });
      const remaining = remainingReview ?? remainingFailure;
      await transaction.run.update({ where: { id: runId }, data: {
        status: remainingReview ? 'NEEDS_REVIEW' : remainingFailure ? 'FAILED' : 'CANCELLED',
        errorCategory: remaining?.errorCategory ?? category, errorMessage: remaining?.errorMessage ?? message,
      } });
    });
    return this.detail(userId, runId);
  }

  async retry(userId: string, runId: string) {
    const run = await this.prisma.run.findFirst({
      where: { id: runId, userId },
      include: { canvasVersion: true, nodeRuns: { include: { artifacts: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!run) throw new DomainError('RUN_NOT_FOUND', '运行不存在', HttpStatus.NOT_FOUND);
    if (!['FAILED', 'CANCELLED', 'NEEDS_REVIEW'].includes(run.status)) throw new DomainError('RUN_NOT_RETRYABLE', '当前运行无法重试', HttpStatus.CONFLICT);
    if (run.status === 'NEEDS_REVIEW') {
      throw new DomainError('RUN_RETRY_REQUIRES_REVIEW', '提交结果待确认，请在画布节点上放弃本次提交，或核实提交后再运行。', HttpStatus.CONFLICT);
    }
    const graph = canvasGraphSchema.parse(run.canvasVersion.graph);
    const previousNodes = run.nodeRuns.filter((nodeRun) => nodeRun.attempt === run.attempt);
    if (!previousNodes.length) throw new DomainError('RUN_NOT_RETRYABLE', '找不到上一轮节点记录，无法安全续跑', HttpStatus.CONFLICT);
    const unsafeFailure = previousNodes.find((nodeRun) => (
      ['FAILED', 'NEEDS_REVIEW'].includes(nodeRun.status)
      && resolveRunDiagnostic(nodeRun.errorCategory, nodeRun.errorMessage)?.retryable === false
    ));
    if (unsafeFailure) {
      throw new DomainError('RUN_RETRY_REQUIRES_REVIEW', resolveRunDiagnostic(unsafeFailure.errorCategory, unsafeFailure.errorMessage)?.suggestion ?? '请先人工确认 Provider 任务状态', HttpStatus.CONFLICT);
    }
    const nextAttempt = run.attempt + 1;
    await this.prisma.$transaction(async (transaction) => {
      const claim = await transaction.run.updateMany({
        where: { id: run.id, userId, attempt: run.attempt, status: run.status },
        data: { status: 'QUEUED', stopScheduling: false, attempt: nextAttempt, progress: 0, workerId: null, heartbeatAt: null, cancelRequestedAt: null, startedAt: null, finishedAt: null, errorCategory: null, errorMessage: null },
      });
      if (claim.count !== 1) throw new DomainError('RUN_RETRY_STALE', '运行已由其他请求更新，请刷新后检查当前任务；没有重复提交。', HttpStatus.CONFLICT);
      const graphNodes = new Map(graph.nodes.map((node) => [node.id, node]));
      for (const previous of previousNodes) {
        const node = graphNodes.get(previous.nodeId);
        if (!node) continue;
        const succeeded = previous.status === 'SUCCEEDED';
        const partialMedia = (node.type === 'generate.image' || node.type === 'generate.video') && outputAssetIds(previous.output).length > 0;
        const resumeProviderTask = Boolean(previous.providerTaskId && canResumeProviderTask(previous.errorCategory, previous.status));
        const created = await transaction.nodeRun.create({
          data: {
            runId: run.id,
            nodeId: previous.nodeId,
            nodeType: previous.nodeType,
            attempt: nextAttempt,
            status: succeeded ? 'SUCCEEDED' : 'WAITING',
            provider: succeeded ? 'cache' : resumeProviderTask ? previous.provider : null,
            providerTaskId: resumeProviderTask ? previous.providerTaskId : null,
            ...(previous.input === null ? {} : { input: previous.input as Prisma.InputJsonValue }),
            ...((succeeded || partialMedia) && previous.output !== null ? { output: previous.output as Prisma.InputJsonValue } : {}),
            startedAt: succeeded ? previous.startedAt ?? previous.finishedAt ?? new Date() : null,
            finishedAt: succeeded ? previous.finishedAt ?? new Date() : null,
          },
        });
        if (previous.artifacts.length) {
          await transaction.artifact.createMany({
            data: previous.artifacts.map((artifact) => ({
              runId: run.id,
              nodeRunId: created.id,
              assetId: artifact.assetId,
              kind: artifact.kind,
              name: artifact.name,
              mimeType: artifact.mimeType,
              textContent: artifact.textContent,
              jsonContent: artifact.jsonContent === null ? Prisma.JsonNull : artifact.jsonContent as Prisma.InputJsonValue,
            })),
          });
        }
      }
    });
    return this.detail(userId, runId);
  }

  async pauseQueue(userId: string): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { queuePausedAt: new Date() } });
  }

  async resumeQueue(userId: string): Promise<void> {
    await this.prisma.user.update({ where: { id: userId }, data: { queuePausedAt: null } });
  }

  private async requireRun(userId: string, runId: string): Promise<Run> {
    const run = await this.prisma.run.findFirst({ where: { id: runId, userId } });
    if (!run) throw new DomainError('RUN_NOT_FOUND', '运行不存在', HttpStatus.NOT_FOUND);
    return run;
  }

  private async requireBatch(userId: string, batchId: string) {
    const batch = await this.prisma.batch.findFirst({ where: { id: batchId, userId } });
    if (!batch) throw new DomainError('BATCH_NOT_FOUND', '批次不存在', HttpStatus.NOT_FOUND);
    return batch;
  }

  private async latestNodeRuns(userId: string, canvasId: string) {
    const relation = { userId, canvasId };
    const include = { artifacts: { orderBy: { createdAt: 'asc' as const } } };
    const orderBy = [{ createdAt: 'desc' as const }, { updatedAt: 'desc' as const }];
    const [active, terminal] = await Promise.all([
      this.prisma.nodeRun.findMany({
        where: { run: relation, status: { in: ['WAITING', 'SUBMITTING', 'RUNNING'] } },
        include,
        orderBy,
        distinct: ['nodeId'],
      }),
      this.prisma.nodeRun.findMany({
        where: { run: relation, status: { notIn: ['WAITING', 'SUBMITTING', 'RUNNING'] } },
        include,
        orderBy,
        distinct: ['nodeId'],
      }),
    ]);
    const latestByNode = new Map(terminal.map((nodeRun) => [nodeRun.nodeId, nodeRun]));
    for (const nodeRun of active) {
      const latest = latestByNode.get(nodeRun.nodeId);
      if (!latest
        || nodeRun.createdAt.getTime() > latest.createdAt.getTime()
        || (nodeRun.createdAt.getTime() === latest.createdAt.getTime() && nodeRun.updatedAt.getTime() > latest.updatedAt.getTime())) {
        latestByNode.set(nodeRun.nodeId, nodeRun);
      }
    }
    return [...latestByNode.values()].sort((left, right) => right.updatedAt.getTime() - left.updatedAt.getTime());
  }

  private assertComfyUiInputLimits(
    graph: CanvasGraph,
    videoNodes: Array<Extract<CanvasNode, { type: 'generate.video' }>>,
    configs: Record<string, { template: ComfyUiWorkflowTemplate }>,
    assetKinds: Map<string, AssetKind>,
    cachedByNode?: Map<string, ReusableNodeResult>,
    reusableNodeIds?: Set<string>,
  ): void {
    const labels: Record<AssetKind, string> = { image: '图片', video: '视频', audio: '音频' };
    for (const videoNode of videoNodes.filter((node) => node.config.provider === 'comfyui')) {
      const config = videoNode.config.comfyUiConfigId ? configs[videoNode.config.comfyUiConfigId] : undefined;
      if (!config) continue;
      const referenced = {
        image: new Set<string>(),
        video: new Set<string>(),
        audio: new Set<string>(),
      } satisfies Record<AssetKind, Set<string>>;
      const sourceIds = selectVideoInputNodeIds(
        graph,
        videoNode.id,
        videoNode.config.content?.template ?? videoNode.config.prompt,
        (sourceId) => {
          const cached = cachedByNode?.get(sourceId);
          if (cached) return outputAssetIds(cached.output).length > 0;
          const source = graph.nodes.find((node) => node.id === sourceId);
          return source?.type === 'asset.reference' || source?.type === 'generate.image' || source?.type === 'generate.video';
        },
      );
      for (const sourceId of sourceIds) {
        const source = graph.nodes.find((node) => node.id === sourceId);
        if (!source) continue;
        const cached = cachedByNode?.get(sourceId);
        if (cached) {
          for (const assetId of nodeReferenceAssetIds(source, outputAssetIds(cached.output))) {
            const kind = assetKinds.get(assetId);
            if (kind) referenced[kind].add(`asset:${assetId}`);
          }
          if (source.type !== 'asset.reference') continue;
        }
        if (source.type === 'asset.reference') {
          for (const assetId of source.config.assetIds) {
            const kind = assetKinds.get(assetId);
            if (kind) referenced[kind].add(`asset:${assetId}`);
          }
          continue;
        }
        if (source.type !== 'generate.image' && source.type !== 'generate.video') continue;
        const kind: AssetKind = source.type === 'generate.image' ? 'image' : 'video';
        if (reusableNodeIds?.has(source.id)) {
          for (const assetId of nodeReferenceAssetIds(source, outputAssetIds(source.resultSnapshot?.output))) referenced[kind].add(`asset:${assetId}`);
          continue;
        }
        referenced[kind].add(`node:${source.id}:cover`);
      }
      for (const kind of ['image', 'video', 'audio'] as const) {
        const count = referenced[kind].size;
        if (!count) continue;
        const group = config.template.media.find((candidate) => candidate.kind === kind);
        if (!group) {
          throw new DomainError(
            'COMFYUI_INPUT_TYPE_UNSUPPORTED',
            `节点“${videoNode.name}”当前工作流不支持${labels[kind]}引用（本次 ${count} 个）`,
            HttpStatus.UNPROCESSABLE_ENTITY,
            { nodeId: videoNode.id, kind, count },
          );
        }
        if (count > group.capacity) {
          throw new DomainError(
            'COMFYUI_INPUT_LIMIT_EXCEEDED',
            `节点“${videoNode.name}”${labels[kind]}引用 ${count} 个，当前工作流最多支持 ${group.capacity} 个`,
            HttpStatus.UNPROCESSABLE_ENTITY,
            { nodeId: videoNode.id, kind, count, capacity: group.capacity },
          );
        }
      }
    }
  }

  private assetReferences(graph: CanvasGraph): Array<{ assetId: string; nodeId: string }> {
    return graph.nodes.flatMap((node) => {
      if (node.type === 'asset.reference') return node.config.assetIds.map((assetId) => ({ assetId, nodeId: node.id }));
      return [];
    });
  }

  private jsonStringArray(value: Prisma.JsonValue | undefined): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  }

  private toDto(run: Pick<Run, 'id' | 'projectId' | 'canvasId' | 'mode' | 'targetNodeId' | 'targetGroupId' | 'status' | 'stopScheduling' | 'progress' | 'attempt' | 'errorCategory' | 'errorMessage' | 'createdAt' | 'updatedAt'>) {
    return {
      id: run.id,
      projectId: run.projectId,
      canvasId: run.canvasId,
      mode: run.mode,
      targetNodeId: run.targetNodeId,
      targetGroupId: run.targetGroupId ?? null,
      status: run.status,
      progress: run.progress,
      stopScheduling: run.stopScheduling ?? false,
      attempt: run.attempt,
      errorCategory: run.errorCategory,
      errorMessage: run.errorMessage,
      diagnostic: resolveRunDiagnostic(run.errorCategory, run.errorMessage),
      createdAt: run.createdAt.toISOString(),
      updatedAt: run.updatedAt.toISOString(),
    };
  }
}
