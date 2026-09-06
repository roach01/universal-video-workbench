import type { ProductionArtifactV1 } from './production-plan.js';

/** Metadata only. Creative text is fetched explicitly when the script is opened. */
export interface ProductionScriptSummary {
  documentCount: number;
  plannedSegments: number;
  writtenSegments: number;
  staleSegments: number;
  imagePlans: number;
  videoPrompts: number;
  durationMs: number | null;
  generationDurationMs: number;
  minGenerationDurationMs: number;
  acceptedMvPlan?: {
    editArtifactId: string;
    totalDurationMs: number;
    slots: Array<{ shotId: string; startMs: number; endMs: number; mode?: 'story' | 'performance' | 'insert'; storyTime?: string }>;
  };
}

export function summarizeProductionScript(artifacts: ProductionArtifactV1[]): ProductionScriptSummary {
  const latest = new Map<string, ProductionArtifactV1>();
  for (const artifact of artifacts) {
    const key = artifact.kind === 'SHOT_PLAN' ? `${artifact.kind}:${artifact.content.shotId}`
      : artifact.kind === 'PROMPT_PACKAGE' ? `${artifact.kind}:${artifact.content.mediaType}:${artifact.content.nodeStableKey}` : artifact.kind;
    const previous = latest.get(key);
    const active = (item: ProductionArtifactV1) => item.status === 'DRAFT' || item.status === 'ACCEPTED';
    if (!previous || active(artifact) && !active(previous)
      || active(artifact) === active(previous) && previous.artifactVersion < artifact.artifactVersion) latest.set(key, artifact);
  }
  const current = [...latest.values()];
  const edit = latest.get('EDIT_PLAN');
  const story = latest.get('STORY');
  const slotIds = edit?.kind === 'EDIT_PLAN' ? new Set(edit.content.shots.map(shot => shot.shotId)) : undefined;
  const shots = current.filter(artifact => artifact.kind === 'SHOT_PLAN' && (!slotIds || slotIds.has(artifact.content.shotId)));
  // A work-in-progress draft must never change the accepted movie's ratio.
  const acceptedEdit = artifacts.filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'EDIT_PLAN' }> => artifact.kind === 'EDIT_PLAN' && artifact.status === 'ACCEPTED')
    .sort((a, b) => b.artifactVersion - a.artifactVersion)[0];
  const acceptedShots = artifacts.filter((artifact): artifact is Extract<ProductionArtifactV1, { kind: 'SHOT_PLAN' }> => artifact.kind === 'SHOT_PLAN' && artifact.status === 'ACCEPTED')
    .sort((a, b) => b.artifactVersion - a.artifactVersion);
  const acceptedMvPlan = acceptedEdit ? {
    editArtifactId: acceptedEdit.id,
    totalDurationMs: acceptedEdit.content.totalDurationMs,
    slots: acceptedEdit.content.shots.map(slot => {
      const shot = acceptedShots.find(artifact => artifact.content.shotId === slot.shotId
        && artifact.content.editRange.startMs === slot.range.startMs && artifact.content.editRange.endMs === slot.range.endMs);
      const mode = slot.mv?.mode ?? shot?.content.mv?.mode;
      const storyTime = slot.mv?.storyTime ?? shot?.content.mv?.storyTime;
      return { shotId: slot.shotId, startMs: slot.range.startMs, endMs: slot.range.endMs,
        ...(mode ? { mode } : {}), ...(storyTime ? { storyTime } : {}),
      };
    }),
  } : undefined;
  return {
    documentCount: current.filter(artifact => ['STORY', 'EDIT_PLAN', 'ASSET_BIBLE'].includes(artifact.kind)).length,
    plannedSegments: slotIds?.size ?? shots.length,
    writtenSegments: shots.length,
    staleSegments: shots.filter(shot => shot.status === 'INVALIDATED').length,
    imagePlans: current.filter(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'IMAGE').length,
    videoPrompts: current.filter(artifact => artifact.kind === 'PROMPT_PACKAGE' && artifact.content.mediaType === 'VIDEO').length,
    durationMs: edit?.kind === 'EDIT_PLAN' ? edit.content.totalDurationMs : story?.kind === 'STORY' ? story.content.durationMs : null,
    generationDurationMs: shots.reduce((sum, shot) => sum + (shot.kind === 'SHOT_PLAN' ? shot.content.generationDurationMs : 0), 0),
    minGenerationDurationMs: 5000,
    ...(acceptedMvPlan ? { acceptedMvPlan } : {}),
  };
}
