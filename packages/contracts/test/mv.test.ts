import { describe, expect, it } from 'vitest';
import { auditH3Prompt, audioSliceSpecSchema, compileCanvasProductionContext, canvasGraphSchema, parseH3Sections, serializeH3Sections, projectProductionContextSchema, duplicateCanvasGraph, videoFrameSelectionSchema, findCreativeExecutionDirective } from '../src/index.js';
const prompt = `subject_definitions\n<Subject 1> is the singer in <Picture 1>.\n<Audio 1> is the original recording.\nsummary\n[reference generation + audio reuse] <Subject 1> sings to <Audio 1>.\nretention_analysis\n<Subject 1>: fully_preserved.\n<Audio 1>: fully_copy - reuse the complete recording.\ndetailed_description\n[Shot 1] <Subject 1> (S1) sings <d>[Chinese] 测试.</d> in sync with <Audio 1>.\noverall_soundscape\nN/A\nnon_diegetic_music\n<Audio 1> supplies the complete soundtrack.`;
describe('MV final input invariants', () => {
  it.each([' ', '\n\n'])('keeps leading style notes inside Shot 1 without hiding later cuts (%j)', separator => {
    const sections = parseH3Sections(prompt)!;
    const style = 'Live-action cinema, soft natural light. Keep realistic skin and understated expressions.';
    const action = '<Subject 1> sits beside the window.';
    const cut = '[Shot 2] At 00:04.000, the camera cuts to the table.';
    sections.detailed_description = `${style}${separator}[Shot 1] ${action}\n\n${cut}`;
    const raw = prompt.replace(parseH3Sections(prompt)!.detailed_description, sections.detailed_description);
    expect(auditH3Prompt(raw, { imageCount: 1, audioCount: 1, durationSeconds: 8 }).errors).toEqual([]);
    const compiled = serializeH3Sections(sections);
    const description = parseH3Sections(compiled)!.detailed_description;
    expect(description).toBe(`[Shot 1] ${style}\n${action}\n\n${cut}`);
    expect(serializeH3Sections(parseH3Sections(compiled)!)).toBe(compiled);
  });

  it('normalizes zero after leading style notes but retains invalid opening and cut times', () => {
    const sections = parseH3Sections(prompt)!;
    const compile = (description: string) => serializeH3Sections({ ...sections, detailed_description: description });
    const audit = (description: string) => auditH3Prompt(compile(description), { imageCount: 1, audioCount: 1, durationSeconds: 8 });
    expect(parseH3Sections(compile('Natural light. [Shot 1] At 00:00.000, <Subject 1> walks.'))!.detailed_description).toBe('[Shot 1] Natural light.\n<Subject 1> walks.');
    expect(audit('Natural light. [Shot 1] At 00:02.000, <Subject 1> walks.').errors).toContain('Shot 1 必须从 0 秒开始；后续镜头使用切镜时间');
    expect(audit('Natural light. [Shot 1] <Subject 1> walks.\n[Shot 2] At 00:09.000, cut closer.').errors).toContain('Shot 2 切镜时间越界或不递增');
    expect(audit('Natural light. [Shot 2] At 00:04.000, cut closer.').passed).toBe(false);
    expect(audit('Natural light. [Shot 1] <Subject 1> walks.\n[Shot 1] <Subject 1> sits.').errors).toContain('Shot 编号必须从 1 连续递增，不得重复或跳号');
  });

  it('separates operational pauses from legitimate visual holding actions', () => {
    for (const text of ['PLANNING ONLY', 'HOLD: do not submit until validator repaired', '演唱暂停生成', '等待程序修复', '不触碰 S11 暂停分支', 'After clearance, generate the take']) expect(findCreativeExecutionDirective(text)).not.toBeNull();
    for (const text of ['Hold the lamp steadily.', 'The actor pauses at the doorway.', '小伟暂停脚步，握住门把手。', 'No new vocals are requested.']) expect(findCreativeExecutionDirective(text)).toBeNull();
  });
  it('preserves and remaps the actual video dependency when duplicating a frame node', () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'frame', type: 'asset.reference', name: 'tail', position: { x: 0, y: 0 }, config: { assetIds: [], videoFrame: { sourceNodeId: 'previous', selection: { position: 'last', timeMs: 8000 } } } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    graph.nodes.push({ id: 'previous', type: 'asset.reference', name: 'source', position: { x: -300, y: 0 }, config: { assetIds: ['take'] } });
    expect(videoFrameSelectionSchema.safeParse({ position: 'at' }).success).toBe(false);
    expect(duplicateCanvasGraph(graph, (_kind, id) => `copied-${id}`).graph.nodes[0]).toMatchObject({ config: { videoFrame: { sourceNodeId: 'copied-previous', selection: { position: 'last', timeMs: 8000 } } } });
  });
  it('canonicalizes historical headings without falling back to a generic preamble', () => {
    const sections = parseH3Sections(prompt)!;
    expect(sections).not.toBeNull();
    expect(serializeH3Sections(sections).startsWith('subject_definitions:\n')).toBe(true);
    expect(auditH3Prompt(serializeH3Sections(sections), { imageCount: 1, audioCount: 1, durationSeconds: 5, performance: true, performanceMode: 'generated-vocal' }).passed).toBe(true);
  });
  it('accepts audio-driven lip sync without inventing lyrics, a speaker voice or copied audio', () => {
    const sections = parseH3Sections(prompt)!;
    sections.summary = '[reference generation + audio reference] Create a visual performance following the original recording.';
    sections.retention_analysis = '<Subject 1>: fully_preserved. <Audio 1>: reference - use the original syllable timing for mouth articulation.';
    sections.detailed_description = '[Shot 1] <Subject 1> lip-syncs to the original vocal timing in <Audio 1> with visible mouth movements and a restrained expression. No new vocals are requested.';
    sections.overall_soundscape = 'No new vocals. Discard generated sound and use the original recording in the final edit.';
    sections.non_diegetic_music = 'N/A';
    const compiled = serializeH3Sections(sections);
    const input = { imageCount: 1, audioCount: 1, durationSeconds: 5, performance: true };
    expect(auditH3Prompt(compiled, input).passed).toBe(true);
    expect(auditH3Prompt(compiled, { ...input, performanceMode: 'lip-sync' }).passed).toBe(true);
    expect(auditH3Prompt(serializeH3Sections({ ...sections, detailed_description: '[Shot 1] <Subject 1> mouths only the existing vocal content of <Audio 1> at its actual timing, without producing a new sung voice.' }), input).passed).toBe(true);
    expect(auditH3Prompt(compiled, { ...input, performanceMode: 'generated-vocal' }).errors.join(' ')).toContain('原语言歌词');
    expect(auditH3Prompt(compiled, { ...input, audioCount: 0 }).passed).toBe(false);
    for (const description of [
      '[Shot 1] <Subject 1> looks toward the street while <Audio 1> plays.',
      '[Shot 1] <Subject 1> does not lip-sync to <Audio 1> until the lyrics are verified.',
      '[Shot 1] <Subject 1> lip-syncs to <Audio 2>.',
    ]) expect(auditH3Prompt(serializeH3Sections({ ...sections, detailed_description: description }), input).passed).toBe(false);
  });
  it('combines known H3 task relationships in one canonical bracket without changing the prose', () => {
    const sections = parseH3Sections(prompt)!;
    sections.summary = '[reference generation] [keyframe completion + reference generation] Retain this framing.';
    const serialized = serializeH3Sections(sections);
    expect(parseH3Sections(serialized)!.summary).toBe('[reference generation + keyframe completion] Retain this framing.');
    expect(serializeH3Sections(parseH3Sections(serialized)!)).toBe(serialized);
  });
  it.each(['At 0 seconds,', 'At 0.000 seconds,', 'At local 0.00 seconds,', 'At 00:00.000,'])('accepts a zero-time opening (%s) without changing actions or later cuts', opening => {
    const sections = parseH3Sections(prompt)!;
    const action = '<Subject 1> lowers the rose.\n0.000–3.200: The hand opens.\n[Shot 2] At 00:04.800, the camera cuts to the rose.';
    sections.detailed_description = `[Shot 1] ${opening} ${action}`;
    const raw = Object.entries(sections).map(([name, value]) => `${name}:\n${value}`).join('\n\n');
    const input = { imageCount: 1, audioCount: 1, durationSeconds: 13 };
    expect(auditH3Prompt(raw, input).errors).toEqual([]);
    const serialized = serializeH3Sections(sections);
    expect(parseH3Sections(serialized)!.detailed_description).toBe(`[Shot 1] ${action}`);
    expect(serializeH3Sections(parseH3Sections(serialized)!)).toBe(serialized);
    expect(auditH3Prompt(serialized, input).errors).toEqual([]);
  });
  it.each(['At 1.000 seconds,', 'At local 0.50 seconds,', 'At 00:00.500,'])('rejects a nonzero opening (%s)', opening => {
    const invalid = prompt.replace('[Shot 1]', `[Shot 1] ${opening}`);
    expect(auditH3Prompt(invalid, { imageCount: 1, audioCount: 1, durationSeconds: 13 }).errors).toContain('Shot 1 必须从 0 秒开始；后续镜头使用切镜时间');
  });
  it('rejects two different definitions that reuse the same subject ID', () => {
    const collision = prompt.replace('<Audio 1> is the original recording.', '<Subject 1> is the bridge environment in <Picture 2>.\n<Audio 1> is the original recording.');
    expect(auditH3Prompt(collision, { imageCount: 2, audioCount: 1, durationSeconds: 8 }).errors).toContain('<Subject 1> 重复定义；不同人物、场景或道具必须使用独立编号');
  });
  it('accepts prompt-defined opening and ending pictures in full-reference format', () => {
    const sections = parseH3Sections(prompt)!;
    sections.subject_definitions += '\n<Picture 2> is the first frame of [Shot 1] at 0.00 seconds.\n<Picture 3> is the last frame of [Shot 1] at 15.00 seconds.';
    sections.summary = '[keyframe completion + reference generation + audio reference] Begin from <Picture 2>, continue the action, and end on <Picture 3>.';
    sections.retention_analysis += '\n<Picture 2> ([Shot 1] first frame): fully_preserved - preserve the opening composition.\n<Picture 3> ([Shot 1] last frame): fully_preserved - reach the planned final position.';
    sections.detailed_description = '[Shot 1] The shot begins from <Picture 2>. <Subject 1> walks across the room continuously while <Audio 1> plays. The shot ends on <Picture 3> at 15.00 seconds.';
    const serialized = serializeH3Sections(sections);
    expect(auditH3Prompt(serialized, { imageCount: 3, audioCount: 1, durationSeconds: 15 }).passed).toBe(true);
    expect(parseH3Sections(serialized)).toEqual(sections);
    expect(auditH3Prompt(serialized, { imageCount: 2, audioCount: 1, durationSeconds: 15 }).errors.join(' ')).toContain('<Picture 3> 没有对应的实际输入');
  });
  it('rejects unbound pictures, missing original audio and unresolved variables', () => {
    const audit = auditH3Prompt(prompt + '\n<Picture 2> {{missing}}', { imageCount: 1, audioCount: 0, durationSeconds: 5, performance: true });
    expect(audit.passed).toBe(false);
    expect(audit.errors.join(' ')).toContain('没有对应的实际输入');
    expect(audit.errors.join(' ')).toContain('原曲音频');
    expect(audit.errors.join(' ')).toContain('未解析变量');
  });
  it('does not accumulate production instructions when a compiled graph is compiled again', () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'shot', type: 'generate.video', name: 'Shot', position: { x: 0, y: 0 }, config: { provider: 'autodl', prompt } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const first = compileCanvasProductionContext({ graph });
    const second = compileCanvasProductionContext({ graph: first.graph });
    expect(second.graph).toEqual(first.graph);
  });
  it('does not inject global cast counts or Chinese planning notes into an authored two-person shot', () => {
    const graph = canvasGraphSchema.parse({ nodes: [{ id: 'shot', type: 'generate.video', name: 'Shot', position: { x: 0, y: 0 }, productionContext: { action: '女主坐在右侧' }, config: { provider: 'autodl', prompt } }], edges: [], viewport: { x: 0, y: 0, zoom: 1 } });
    const project = projectProductionContextSchema.parse({ qualityRules: '保留三位指定素材人物身份' });
    const result = compileCanvasProductionContext({ graph, project });
    expect(result.nodes.shot!.prompt).toBe(serializeH3Sections(parseH3Sections(prompt)!));
    expect(result.nodes.shot!.effective.project.qualityRules).toContain('三位');
  });
  it('rejects reversed and oversized audio slices', () => {
    expect(audioSliceSpecSchema.safeParse({ assetId: 'song', startMs: 5000, endMs: 4000 }).success).toBe(false);
    expect(audioSliceSpecSchema.safeParse({ assetId: 'song', startMs: 0, endMs: 16000 }).success).toBe(false);
  });
  it('rejects duplicate cuts, missing timestamps and subjects that are only mentioned in another definition', () => {
    expect(auditH3Prompt(prompt.replace('[Shot 1]', '[Shot 2]'), { imageCount: 1, audioCount: 1, durationSeconds: 8 }).passed).toBe(false);
    const broken = prompt.replace('[Shot 1]', '[Shot 1] Still.\n[Shot 2] Cut closer.');
    expect(auditH3Prompt(broken, { imageCount: 1, audioCount: 1, durationSeconds: 8 }).errors.join(' ')).toContain('切镜时间');
    const undefinedSubject = prompt.replace('<Audio 1> is the original recording.', '<Audio 1> is the original recording for <Subject 9>.');
    expect(auditH3Prompt(undefinedSubject, { imageCount: 1, audioCount: 1, durationSeconds: 8 }).errors.join(' ')).toContain('<Subject 9> 未定义');
  });
});
