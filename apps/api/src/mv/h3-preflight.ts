import {
  auditH3Prompt, nodeReferenceAssetIds, parseH3Sections, serializeH3Sections,
  type CanvasGraph, type CanvasNode, type H3PromptAudit,
} from '@uvb/contracts';
import { selectVideoInputNodeIds } from '../runs/run-selection.js';
import {
  buildPromptReferenceManifest, minimaxH3ReferenceBindingIssues, minimaxH3ReferenceSubjectTags,
  normalizeMinimaxH3ReferenceTags, stripCanvasReferenceTokens,
  type PromptReferenceManifestItem, type PromptReferenceSource,
} from '../worker/prompt-optimizer.js';

type VideoNode = Extract<CanvasNode, { type: 'generate.video' }>;
export interface H3PreflightIssue { code: string; message: string; path: string; }
export interface H3PreflightResult {
  compiledPrompt: string;
  providerPrompt: string;
  /**
   * Every H3 prompt, reference and timing check is advisory. Issues are listed for
   * the operator's one-time confirmation at run creation; `acknowledgeH3Warnings`
   * creates the run, and neither the worker nor the provider gate re-blocks it.
   */
  warnings: H3PreflightIssue[];
  waitingForReferences: boolean;
  promptAudit?: H3PromptAudit;
}

export function isManagedH3Node(node: CanvasNode): node is VideoNode {
  return node.type === 'generate.video'
    && (node.config.provider === 'autodl' || node.config.promptOptimization?.targetModel === 'minimax-h3')
    && Boolean(node.config.mv || node.config.promptOptimization || parseH3Sections(node.config.content?.template ?? node.config.prompt));
}

function timingIssues(node: VideoNode): H3PreflightIssue[] {
  const issues: H3PreflightIssue[] = [];
  const add = (code: string, message: string, path: string) => issues.push({ code, message, path });
  const { mv, audioSlice: audio, editMapping: edit, durationSeconds } = node.config;
  if (!mv) return issues;
  if (durationSeconds < 5 || (edit && edit.timelineEndMs - edit.timelineStartMs < 5_000)) {
    add('MV_MINIMUM_DURATION', '独立 MV 视频和剪辑槽位均须至少 5 秒', 'config.editMapping');
  }
  if (edit && (edit.sourceEndMs > durationSeconds * 1000
    || edit.sourceEndMs - edit.sourceStartMs !== edit.timelineEndMs - edit.timelineStartMs)) {
    add('MV_EDIT_RANGE_INVALID', '素材取用区间与成片时长不一致或超出母片', 'config.editMapping');
  }
  if (mv.mode === 'performance') {
    if (!audio) add('MV_AUDIO_REQUIRED', '对口型镜头必须指定真实原曲切片', 'config.audioSlice');
    else {
      if (audio.endMs - audio.startMs !== durationSeconds * 1000) add('AUDIO_TAKE_DURATION_MISMATCH', '参考音频须覆盖完整生成母片', 'config.audioSlice');
      if (edit && audio.startMs + edit.sourceStartMs !== edit.timelineStartMs) add('MV_AUDIO_SYNC_INVALID', '原曲切片起点加素材取用起点必须等于成片镜头起点', 'config.audioSlice.startMs');
    }
  }
  return issues;
}

/** Bind visual articulation from structured identity and actual provider slots. */
export function compileH3PromptForNode(
  graph: CanvasGraph,
  node: VideoNode,
  template: string,
  references: PromptReferenceManifestItem[],
): H3PreflightResult {
  const warnings: H3PreflightIssue[] = [...timingIssues(node)];
  const warn = (code: string, message: string, path: string) => warnings.push({ code, message, path });
  let compiledPrompt = normalizeMinimaxH3ReferenceTags(template, references);
  if (node.config.promptOptimization?.targetModel === 'minimax-h3') {
    for (const message of minimaxH3ReferenceBindingIssues(compiledPrompt, references)) {
      warn('MINIMAX_H3_REFERENCE_BINDING_INVALID', message, 'config.prompt.subject_definitions');
    }
  }
  const sections = parseH3Sections(compiledPrompt);
  const lipSync = node.config.mv?.mode === 'performance' && node.config.mv.performanceMode !== 'generated-vocal';
  if (lipSync && sections) {
    const characterIds = node.productionContext?.characterIds ?? [];
    const performerId = node.config.mv?.performerCharacterId ?? (characterIds.length === 1 ? characterIds[0] : undefined);
    const personReferences = references.map(ref => {
      const subjects = minimaxH3ReferenceSubjectTags(compiledPrompt, ref.token);
      return { ...ref, subjectTag: subjects.length === 1 ? subjects[0] : undefined };
    }).filter(ref => {
      if (ref.role !== 'subject' || !ref.subjectTag || !ref.mediaTags.some(tag => tag.kind === 'image')) return false;
      const source = graph.nodes.find(item => item.id === ref.nodeId);
      if (source?.type === 'asset.reference' && source.config.videoFrame) return false;
      return source?.type !== 'generate.image' || !source.config.productionRole
        || ['character.turnaround', 'character-costume.turnaround'].includes(source.config.productionRole);
    });
    const matching = performerId ? personReferences.filter(ref => {
      const identities = graph.nodes.find(source => source.id === ref.nodeId)?.productionContext?.characterIds ?? [];
      return identities.length === 1 && identities[0] === performerId;
    }) : [];
    // Compatibility for a single unambiguous legacy actor; never infer a person
    // from the scene, keyframe, display name, or the first item in a cast list.
    const candidates = matching.length ? matching : characterIds.length <= 1 && personReferences.length === 1
      && !(graph.nodes.find(source => source.id === personReferences[0]!.nodeId)?.productionContext?.characterIds.length)
      ? personReferences : [];
    const performer = candidates.find(ref => {
      const source = graph.nodes.find(item => item.id === ref.nodeId);
      return source?.type === 'generate.image' && source.config.productionRole === 'character-costume.turnaround';
    }) ?? candidates[0];
    if (node.config.mv?.performerCharacterId && characterIds.length && !characterIds.includes(node.config.mv.performerCharacterId)) {
      warn('H3_PERFORMER_INVALID', '对口型演员不属于本镜人物', 'config.mv.performerCharacterId');
    }
    if (!performer || (!performerId && node.productionSource)) {
      warn('H3_PERFORMER_BINDING_REQUIRED', '明确对口型演员，并连接该人物身份或年代造型的主体参考', 'config.mv.performerCharacterId');
    }
    const audioReferences = [...new Map(references.flatMap(ref => ref.mediaTags.filter(tag => tag.kind === 'audio')).map(tag => [tag.tag, tag])).values()];
    const audio = audioReferences.length === 1 ? audioReferences[0] : undefined;
    if (!audio) warn('H3_AUDIO_BINDING_REQUIRED', '对口型镜头须绑定唯一的原曲音频输入', 'config.audioSlice');
    if (performer && audio) {
      const instruction = `${performer.subjectTag} lip-syncs with visible mouth movements matching the existing vocal articulation and timing in ${audio.tag}; keep the recorded vocal performance unchanged.`;
      // Replace only our exact generated sentence. A performer change must not
      // leave the old actor lip-syncing as well; all authored prose stays intact.
      sections.detailed_description = sections.detailed_description
        .replace(/<Subject \d+> lip-syncs with visible mouth movements matching the existing vocal articulation and timing in <Audio \d+>; keep the recorded vocal performance unchanged\.\s*/gu, '')
        .replace(/\[Shot 1\]\s*/u, `[Shot 1] ${instruction}\n`);
    }
  }
  if (sections) compiledPrompt = serializeH3Sections(sections);
  const providerPrompt = stripCanvasReferenceTokens(compiledPrompt);
  const counts = { image: 0, audio: 0, video: 0 };
  const countedMedia = new Set<string>();
  for (const ref of references) for (const tag of ref.mediaTags) if (!countedMedia.has(tag.tag)) {
    counts[tag.kind]++;
    countedMedia.add(tag.tag);
  }
  const promptAudit = auditH3Prompt(providerPrompt, {
    imageCount: counts.image, audioCount: counts.audio, videoCount: counts.video,
    durationSeconds: node.config.durationSeconds, performance: node.config.mv?.mode === 'performance',
    performanceMode: node.config.mv?.performanceMode,
  });
  for (const message of promptAudit.errors) {
    const path = `config.prompt.${message.match(/^(subject_definitions|summary|retention_analysis|detailed_description|overall_soundscape|non_diegetic_music)/u)?.[1] ?? 'body'}`;
    warn('H3_PROMPT_AUDIT_FAILED', message, path);
  }
  return { compiledPrompt, providerPrompt, warnings, waitingForReferences: false, promptAudit };
}

/** Structural preflight uses expected slots; Worker repeats it with real assets. */
export function preflightH3CanvasNode(graph: CanvasGraph, nodeId: string): H3PreflightResult {
  const node = graph.nodes.find(item => item.id === nodeId);
  if (!node || !isManagedH3Node(node)) return { compiledPrompt: '', providerPrompt: '', warnings: [], waitingForReferences: false };
  const template = node.config.content?.template ?? node.config.prompt;
  const ids = selectVideoInputNodeIds(graph, node.id, template, sourceId => Boolean(graph.nodes.find(item => item.id === sourceId)?.resultSnapshot));
  const sources: PromptReferenceSource[] = [];
  let waitingForReferences = false;
  for (const id of ids) {
    const source = graph.nodes.find(item => item.id === id)!;
    const role = graph.edges.find(edge => edge.source === id && edge.target === node.id)?.referenceRole;
    const kind = source.type === 'generate.video' || role === 'motion' ? 'video'
      : role === 'audio' || (source.type === 'asset.reference' && source.config.mediaRole === 'master-audio') ? 'audio'
        : source.type === 'generate.image' || source.type === 'asset.reference' ? 'image' : undefined;
    if (!kind) continue;
    const assetIds = nodeReferenceAssetIds(source, source.type === 'asset.reference' ? source.config.assetIds
      : source.resultSnapshot?.artifacts.flatMap(artifact => artifact.assetId && artifact.kind === kind.toUpperCase() ? [artifact.assetId] : []) ?? []);
    if (!assetIds.length) waitingForReferences = true;
    sources.push({ nodeId: id, mediaKinds: [kind], media: assetIds.length ? assetIds.map(assetId => ({ kind, assetId })) : [{ kind }] });
  }
  const result = compileH3PromptForNode(graph, node, template, buildPromptReferenceManifest(graph, node.id, sources));
  for (const match of template.matchAll(/\{\{node:([^{}]+)\}\}/gu)) {
    if (!ids.includes(match[1]!)) result.warnings.push({ code: 'H3_REFERENCE_DISCONNECTED', message: `引用 ${match[1]} 未连接到本镜，不能编译为实际媒体输入`, path: 'config.prompt' });
  }
  result.waitingForReferences = waitingForReferences;
  const master = graph.nodes.find(item => item.type === 'asset.reference' && (item.id === 'mv-master-audio' || item.config.mediaRole === 'master-audio'));
  if (node.config.mv?.mode === 'performance' && master?.type === 'asset.reference' && node.config.audioSlice
    && !master.config.assetIds.includes(node.config.audioSlice.assetId)) result.warnings.push({
    code: 'MV_AUDIO_MASTER_MISMATCH', message: '对口型切片与本项目原曲不是同一素材', path: 'config.audioSlice.assetId',
  });
  return result;
}
