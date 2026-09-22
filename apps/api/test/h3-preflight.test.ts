import { describe, expect, it } from 'vitest';
import { canvasGraphSchema, canvasNodeSchema, parseH3Sections, type CanvasGraph } from '@uvb/contracts';
import { preflightH3CanvasNode } from '../src/mv/h3-preflight.js';
import { buildPromptReferenceManifest, minimaxH3ReferenceBindingIssues, normalizeMinimaxH3ReferenceTags } from '../src/worker/prompt-optimizer.js';
import { resolveVideoInputSources } from '../src/worker/video-inputs.js';

function fixture(): CanvasGraph {
  return canvasGraphSchema.parse({ nodes: [
    { id: 'room', type: 'asset.reference', name: 'Room', position: { x: 0, y: 0 }, config: { assetIds: ['room-image'] } },
    { id: 'actor', type: 'asset.reference', name: 'Actor', position: { x: 0, y: 100 }, productionContext: { characterIds: ['actor-a'] }, config: { assetIds: ['actor-image'] } },
    { id: 'song', type: 'asset.reference', name: 'Original song', position: { x: 0, y: 200 }, config: { assetIds: ['song-asset'], mediaRole: 'master-audio' } },
    { id: 'take', type: 'generate.video', name: 'Performance', position: { x: 400, y: 0 }, productionContext: { characterIds: ['actor-a'] }, config: {
      provider: 'autodl', resolution: '768p', durationSeconds: 8,
      mv: { takeId: 'take', mode: 'performance', performerCharacterId: 'actor-a' },
      audioSlice: { assetId: 'song-asset', startMs: 36_000, endMs: 44_000 },
      editMapping: { timelineStartMs: 37_000, timelineEndMs: 44_000, sourceStartMs: 1000, sourceEndMs: 8000 },
      prompt: `subject_definitions:
{{node:actor}} <Subject 1> is the actor in <Picture 1>.
{{node:room}} <Subject 2> is the room in <Picture 2>.
{{node:song}} <Audio 1> is the original recording.
summary:
[reference generation + audio reference] The actor remains in the room.
retention_analysis:
<Subject 1>: fully_preserved. <Subject 2>: fully_preserved. <Audio 1>: reference - original vocal timing.
detailed_description:
[Shot 1] <Subject 1> holds the lamp in <Subject 2>. The camera slowly moves closer.
overall_soundscape:
N/A
non_diegetic_music:
<Audio 1> supplies the original music.`,
    } },
  ], edges: [
    { id: 'room-take', source: 'room', target: 'take', referenceRole: 'scene' },
    { id: 'actor-take', source: 'actor', target: 'take', referenceRole: 'subject' },
    { id: 'song-take', source: 'song', target: 'take', referenceRole: 'audio' },
  ], viewport: { x: 0, y: 0, zoom: 1 } });
}

describe('H3 shared preflight', () => {
  it('compiles style notes before Shot 1 through the same API and worker preflight without changing the canvas', () => {
    const graph = fixture();
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    delete node.config.mv;
    node.config.prompt = node.config.prompt.replace('[Shot 1]', 'Live-action cinema, natural lighting and realistic skin. [Shot 1]')
      .replace('The camera slowly moves closer.', 'The camera slowly moves closer.\n[Shot 2] At 00:04.000, the camera cuts to the lamp.');
    const authored = node.config.prompt;
    const result = preflightH3CanvasNode(graph, node.id);
    expect(result.warnings).toEqual([]);
    expect(parseH3Sections(result.providerPrompt)!.detailed_description).toMatch(/^\[Shot 1\] Live-action cinema/);
    expect(result.providerPrompt).toContain('[Shot 2] At 00:04.000,');
    expect(node.config.prompt).toBe(authored);
    node.config.prompt = result.compiledPrompt;
    expect(preflightH3CanvasNode(graph, node.id)).toEqual(result);
  });

  it.each(['prefix', 'suffix', 'multiline'] as const)('binds two states of one prop without merging media slots or renumbering subjects (%s)', placement => {
    const graph = canvasGraphSchema.parse({ nodes: [
      ...['rose', 'closed', 'open'].map(id => ({ id, name: id, type: 'asset.reference', position: { x: 0, y: 0 }, config: { assetIds: [`${id}-image`] } })),
      { id: 'take', name: 'Box closes', type: 'generate.video', position: { x: 400, y: 0 }, config: {
        provider: 'autodl', resolution: '768p', durationSeconds: 8, promptOptimization: { targetModel: 'minimax-h3' },
        prompt: `subject_definitions:
<Subject 4> is one walnut box, derived from ${placement === 'prefix' ? '{{node:open}} <Picture 1> for its open state, and {{node:closed}} <Picture 2> for its closed state.' : `<Picture 1>{{node:open}} for its open state, and${placement === 'multiline' ? '\n' : ' '}<Picture 2>{{node:closed}} for its closed state.`}
<Subject 5> is the rose, derived from <Picture 3>{{node:rose}}.
summary:
[reference generation] <Subject 4> closes beside <Subject 5>.
retention_analysis:
<Subject 4>: fully_preserved, both images show the same physical box. <Subject 5>: fully_preserved.
detailed_description:
[Shot 1] The lid of <Subject 4> slowly closes beside <Subject 5>, starting from <Picture 1> and ending at <Picture 2>.
overall_soundscape:
A soft wooden click.
non_diegetic_music:
N/A`,
      } },
    ], edges: ['rose', 'closed', 'open'].map(id => ({ id: `${id}-take`, source: id, target: 'take', referenceRole: 'subject' })), viewport: { x: 0, y: 0, zoom: 1 } });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    const preflight = preflightH3CanvasNode(graph, node.id);
    expect(preflight.warnings).toEqual([]);
    expect(preflight.providerPrompt).toContain('<Subject 4> is one walnut box');
    expect(preflight.providerPrompt).toContain('<Subject 5> is the rose, derived from <Picture 1>');
    expect(preflight.providerPrompt).toContain('starting from <Picture 3> and ending at <Picture 2>');
    const sources = resolveVideoInputSources(node.id, node.config.prompt, graph, [], { deduplicateAssets: false });
    const manifest = buildPromptReferenceManifest(graph, node.id, sources.map(source => ({ nodeId: source.nodeId, mediaKinds: ['image'], media: source.assetIds.map(assetId => ({ assetId, kind: 'image' })) })));
    const workerPrompt = normalizeMinimaxH3ReferenceTags(node.config.prompt, manifest);
    expect(minimaxH3ReferenceBindingIssues(workerPrompt, manifest)).toEqual([]);
    expect(parseH3Sections(workerPrompt)).toEqual(parseH3Sections(preflight.compiledPrompt));
    node.config.prompt = preflight.compiledPrompt;
    expect(preflightH3CanvasNode(graph, node.id).compiledPrompt).toBe(preflight.compiledPrompt);
  });

  it('reports missing token/media bindings as confirmable warnings instead of blocking preflight', () => {
    const graph = fixture();
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.promptOptimization = { targetModel: 'minimax-h3' };
    node.config.prompt = node.config.prompt.replace('{{node:actor}} ', '');
    expect(preflightH3CanvasNode(graph, node.id).warnings).toContainEqual(expect.objectContaining({ code: 'MINIMAX_H3_REFERENCE_BINDING_INVALID' }));
  });

  it('treats a freeform prompt without the six H3 fields as a confirmable warning', () => {
    const graph = fixture();
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    delete node.config.mv;
    node.config.promptOptimization = { targetModel: 'minimax-h3' };
    node.config.prompt = '成年女主在房间里抬头看向窗外，镜头缓慢推进。';
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: 'H3_PROMPT_AUDIT_FAILED', message: '提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀',
    }));
    expect(result.providerPrompt).toContain('成年女主在房间里抬头看向窗外');
  });

  it('keeps timing, performer and audio problems advisory so the run can still be created', () => {
    const graph = fixture();
    graph.edges = graph.edges.filter(edge => edge.source !== 'song');
    const take = graph.nodes.find(item => item.id === 'take')!;
    if (take.type !== 'generate.video') throw new Error('fixture');
    take.config.prompt = take.config.prompt.replace('[Shot 1] ', '[Shot 2] ');
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings.map(issue => issue.code)).toEqual(expect.arrayContaining(['H3_AUDIO_BINDING_REQUIRED']));
    expect(result.warnings.some(issue => issue.message.includes('Shot 编号必须从 1 连续递增'))).toBe(true);
  });

  it.each(['context', 'reference'] as const)('keeps a %s image subject distinct from the scene when input order changes', referenceRole => {
    const graph = fixture();
    graph.edges.find(edge => edge.source === 'actor')!.referenceRole = referenceRole;
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    delete node.config.mv;
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toEqual([]);
    expect(result.providerPrompt).toContain('<Subject 1> is the actor in <Picture 2>');
    expect(result.providerPrompt).toContain('<Subject 2> is the room in <Picture 1>');
    expect(result.providerPrompt).toContain('<Subject 1> holds the lamp in <Subject 2>');
    node.config.prompt = result.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(result.compiledPrompt);
  });
  it('rejects ambiguous authored subjects instead of repairing only their definition lines', () => {
    const graph = fixture();
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    delete node.config.mv;
    node.config.prompt = node.config.prompt.replaceAll('<Subject 2>', '<Subject 1>');
    expect(preflightH3CanvasNode(graph, 'take').warnings.some(issue => issue.message.includes('重复定义'))).toBe(true);
  });
  it('keeps ordinary freeform video prompts outside the six-field H3 audit', () => {
    const graph = fixture();
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    delete node.config.mv;
    node.config.prompt = 'The actor walks across the room.';
    expect(preflightH3CanvasNode(graph, 'take')).toMatchObject({ warnings: [], compiledPrompt: '' });
  });
  it.each([undefined, 'actor-b', 'missing'])('uses only the generated cover in preflight and downstream inputs (%s)', coverAssetId => {
    const graph = fixture();
    graph.nodes[1] = canvasNodeSchema.parse({ ...graph.nodes[1], type: 'generate.image', config: { prompt: 'actor' }, coverAssetId,
      resultSnapshot: { output: { assetIds: ['actor-a', 'actor-b'] }, capturedAt: '2026-09-15T00:00:00.000Z',
        artifacts: ['actor-a', 'actor-b'].map(assetId => ({ assetId, kind: 'IMAGE', name: assetId, mimeType: 'image/png', textContent: null, jsonContent: null, createdAt: '2026-09-15T00:00:00.000Z' })),
      },
    });
    const preflight = preflightH3CanvasNode(graph, 'take');
    expect(preflight.waitingForReferences).toBe(false);
    expect(preflight.warnings).toEqual([]);
    const sources = resolveVideoInputSources('take', '', graph, [{ nodeId: 'actor', output: { assetIds: ['actor-a', 'actor-b'] } }]);
    expect(sources.find(source => source.nodeId === 'actor')?.assetIds).toEqual([coverAssetId === 'actor-b' ? 'actor-b' : 'actor-a']);
    expect(graph.nodes[1]!.resultSnapshot?.artifacts.map(artifact => artifact.assetId)).toEqual(['actor-a', 'actor-b']);
  });

  it('keeps both identity and costume tokens when they share one actual image', () => {
    const graph = fixture();
    graph.nodes.splice(2, 0, canvasNodeSchema.parse({ id: 'costume', type: 'asset.reference', name: 'Costume from original image', position: { x: 0, y: 150 }, productionContext: { characterIds: ['actor-a'] }, config: { assetIds: ['actor-image'] } }));
    graph.edges.push({ id: 'costume-take', source: 'costume', target: 'take', referenceRole: 'subject' });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = node.config.prompt.replace('{{node:song}}', '{{node:costume}} <Subject 3> is the same actor and costume in <Picture 3>.\n{{node:song}}');
    const preflight = preflightH3CanvasNode(graph, 'take');
    expect(preflight.warnings).toEqual([]);
    expect(preflight.compiledPrompt).toContain('{{node:costume}} <Subject 3> is the same actor and costume in <Picture 2>');
    const transport = resolveVideoInputSources('take', node.config.prompt, graph, []);
    expect(transport.flatMap(source => source.assetIds)).toEqual(['room-image', 'actor-image', 'song-asset']);
    const semantic = resolveVideoInputSources('take', node.config.prompt, graph, [], { deduplicateAssets: false });
    const manifest = buildPromptReferenceManifest(graph, 'take', semantic.map(source => {
      const kind = source.nodeId === 'song' ? 'audio' as const : 'image' as const;
      return { nodeId: source.nodeId, mediaKinds: [kind], media: source.assetIds.map(assetId => ({ assetId, kind })) };
    }));
    expect(manifest.find(ref => ref.nodeId === 'costume')?.mediaTags[0]?.tag).toBe('<Picture 2>');
    expect(minimaxH3ReferenceBindingIssues(normalizeMinimaxH3ReferenceTags(node.config.prompt, manifest), manifest)).toEqual([]);
    node.config.prompt = preflight.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(preflight.compiledPrompt);
  });
  it('treats aliases of the same original recording as one audio slot', () => {
    const graph = fixture();
    graph.nodes.splice(3, 0, canvasNodeSchema.parse({ id: 'song-copy', type: 'asset.reference', name: 'Same original audio', position: { x: 0, y: 250 }, config: { assetIds: ['song-asset'] } }));
    graph.edges.push({ id: 'song-copy-take', source: 'song-copy', target: 'take', referenceRole: 'audio' });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = node.config.prompt.replace('summary:', '{{node:song-copy}} <Audio 2> refers to the same original recording.\nsummary:');
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toEqual([]);
    expect(result.compiledPrompt).toContain('{{node:song-copy}} <Audio 1> refers to the same original recording.');
    expect(result.providerPrompt).not.toContain('<Audio 2>');
    node.config.prompt = result.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(result.compiledPrompt);
  });
  it('compiles articulation for the actual actor slot, preserves prose and is idempotent', () => {
    const graph = fixture();
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toEqual([]);
    expect(result.providerPrompt).toContain('<Subject 1> lip-syncs');
    expect(result.providerPrompt).toContain('<Subject 1> holds the lamp in <Subject 2>');
    expect(result.providerPrompt).not.toContain('{{node:');
    const node = graph.nodes[3]!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = result.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(result.compiledPrompt);
  });
  it('keeps the singer on the authored subject when identity and costume images jointly define it', () => {
    const graph = fixture();
    graph.nodes.splice(2, 0, canvasNodeSchema.parse({ id: 'costume', type: 'asset.reference', name: 'Costume', position: { x: 0, y: 150 }, productionContext: { characterIds: ['actor-a'] }, config: { assetIds: ['costume-image'] } }));
    graph.edges.push({ id: 'costume-take', source: 'costume', target: 'take', referenceRole: 'subject' });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = node.config.prompt.replace('{{node:actor}} <Subject 1> is the actor in <Picture 1>.', '<Subject 1> is the actor from <Picture 1>{{node:actor}} with the costume from <Picture 3>{{node:costume}}.');
    const result = preflightH3CanvasNode(graph, node.id);
    expect(result.warnings).toEqual([]);
    expect(result.providerPrompt).toContain('<Subject 1> lip-syncs');
    expect(result.providerPrompt).not.toContain('<Subject 3>');
    node.config.prompt = result.compiledPrompt;
    expect(preflightH3CanvasNode(graph, node.id).compiledPrompt).toBe(result.compiledPrompt);
  });
  it('keeps explicit subject references separate despite shared legacy character variables', () => {
    const graph = fixture();
    graph.nodes.splice(2, 0, { id: 'costume', type: 'asset.reference', name: 'Era costume', position: { x: 0, y: 150 }, productionContext: graph.nodes[1]!.productionContext, config: { assetIds: ['costume-image'] } });
    graph.edges.push({ id: 'costume-take', source: 'costume', target: 'take', referenceRole: 'subject' });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = node.config.prompt.replace('{{node:song}}', '{{node:costume}} <Subject 3> is the same actor in <Picture 3>.\n{{node:song}}');
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toEqual([]);
    expect(parseH3Sections(result.providerPrompt)!.subject_definitions).toContain('<Subject 3> is the same actor in <Picture 3>');
    graph.nodes.splice(3, 0, canvasNodeSchema.parse({ id: 'other', type: 'asset.reference', name: 'Other actor', position: { x: 0, y: 160 }, productionContext: { characterIds: ['actor-b'] }, config: { assetIds: ['other-image'] } }));
    graph.edges.push({ id: 'other-take', source: 'other', target: 'take', referenceRole: 'subject' });
    node.config.prompt = node.config.prompt.replace('{{node:song}}', '{{node:other}} <Subject 4> is another person in <Picture 4>.\n{{node:song}}')
      .replace('The camera slowly moves closer.', '<Subject 4> stands behind the actor.');
    const withOther = preflightH3CanvasNode(graph, 'take');
    expect(withOther.warnings).toEqual([]);
    expect(withOther.providerPrompt).toContain('<Subject 4> stands behind the actor.');
    node.config.prompt = withOther.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(withOther.compiledPrompt);
  });
  it('does not replace a missing actor binding with the scene or another person', () => {
    const graph = fixture();
    graph.nodes[1]!.productionContext!.characterIds = ['other-person'];
    expect(preflightH3CanvasNode(graph, 'take').warnings).toContainEqual(expect.objectContaining({ code: 'H3_PERFORMER_BINDING_REQUIRED' }));
  });
  it('requires a single identified actor rather than selecting a face from a group reference', () => {
    const graph = fixture();
    graph.nodes[1]!.productionContext!.characterIds = ['actor-a', 'actor-b'];
    expect(preflightH3CanvasNode(graph, 'take').warnings).toContainEqual(expect.objectContaining({ code: 'H3_PERFORMER_BINDING_REQUIRED' }));
  });
  it('replaces the previous compiler instruction when a two-person shot changes performers', () => {
    const graph = fixture();
    graph.nodes.splice(2, 0, canvasNodeSchema.parse({ id: 'other', type: 'asset.reference', name: 'Other actor', position: { x: 0, y: 150 }, productionContext: { characterIds: ['actor-b'] }, config: { assetIds: ['other-image'] } }));
    graph.edges.push({ id: 'other-take', source: 'other', target: 'take', referenceRole: 'subject' });
    const node = graph.nodes.find(item => item.id === 'take')!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.productionContext!.characterIds = ['actor-a', 'actor-b'];
    node.config.prompt = node.config.prompt.replace('{{node:song}}', '{{node:other}} <Subject 3> is the other actor in <Picture 3>.\n{{node:song}}');
    const first = preflightH3CanvasNode(graph, 'take');
    expect(first.warnings).toEqual([]);
    expect(first.providerPrompt).toContain('<Subject 1> lip-syncs');
    node.config.prompt = first.compiledPrompt;
    node.config.mv!.performerCharacterId = 'actor-b';
    const second = preflightH3CanvasNode(graph, 'take');
    expect(second.warnings).toEqual([]);
    expect(second.providerPrompt).toContain('<Subject 3> lip-syncs');
    expect(second.providerPrompt).not.toContain('<Subject 1> lip-syncs');
    expect(second.providerPrompt).toContain('<Subject 1> holds the lamp in <Subject 2>');
    node.config.prompt = second.compiledPrompt;
    expect(preflightH3CanvasNode(graph, 'take').compiledPrompt).toBe(second.compiledPrompt);
  });
  it.each(['scene.anchor', 'prop.turnaround', 'shot.keyframe'] as const)('does not infer an actor from a %s image mislabeled as a subject', productionRole => {
    const graph = fixture();
    graph.nodes = graph.nodes.map(node => node.id === 'actor' ? canvasNodeSchema.parse({ id: 'actor', type: 'generate.image', name: 'Not a character', position: node.position, config: { prompt: '静态参考', productionRole } }) : node);
    expect(preflightH3CanvasNode(graph, 'take').warnings).toContainEqual(expect.objectContaining({ code: 'H3_PERFORMER_BINDING_REQUIRED' }));
  });
  it('requires real connected original audio, not only a configured time range', () => {
    const graph = fixture();
    graph.edges = graph.edges.filter(edge => edge.source !== 'song');
    expect(preflightH3CanvasNode(graph, 'take').warnings).toContainEqual(expect.objectContaining({ code: 'H3_AUDIO_BINDING_REQUIRED' }));
  });
  it('checks source handles against the original song clock before generation', () => {
    const graph = fixture();
    const node = graph.nodes[3]!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.audioSlice!.startMs += 1000;
    node.config.audioSlice!.endMs += 1000;
    expect(preflightH3CanvasNode(graph, 'take').warnings).toContainEqual(expect.objectContaining({ code: 'MV_AUDIO_SYNC_INVALID' }));
  });
  it('does not disguise paused creative prose by adding a valid mouth-sync instruction', () => {
    const graph = fixture();
    const node = graph.nodes[3]!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.prompt = node.config.prompt.replace('The camera slowly moves closer.', 'HOLD: do not submit until validator repaired.');
    expect(preflightH3CanvasNode(graph, 'take').warnings.some(issue => issue.message.includes('执行控制'))).toBe(true);
  });
  it('allows expected frame inputs to wait for generation without inventing ready media', () => {
    const graph = fixture();
    const room = graph.nodes[0]!;
    if (room.type !== 'asset.reference') throw new Error('fixture');
    room.config.assetIds = [];
    const result = preflightH3CanvasNode(graph, 'take');
    expect(result.warnings).toEqual([]);
    expect(result.waitingForReferences).toBe(true);
  });
  it('validates authored H3 content without blocking on historical production status', () => {
    const graph = fixture();
    const node = graph.nodes[3]!;
    if (node.type !== 'generate.video') throw new Error('fixture');
    node.config.productionReadiness = { status: 'PLANNED', missing: ['摄影稿'] };
    expect(preflightH3CanvasNode(graph, 'take').warnings).toEqual([]);
  });
});
