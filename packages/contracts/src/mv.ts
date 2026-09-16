import { z } from 'zod';

export const videoFrameSelectionSchema = z.object({
  position: z.enum(['first', 'last', 'at']),
  timeMs: z.number().int().nonnegative().optional(),
}).strict().refine(value => value.position !== 'at' || value.timeMs !== undefined, '指定帧需要时间码');
export type VideoFrameSelection = z.infer<typeof videoFrameSelectionSchema>;
export const videoFrameSourceSchema = z.object({
  sourceNodeId: z.string().min(1).max(128),
  selection: videoFrameSelectionSchema,
}).strict();

export const audioSliceSpecSchema = z.object({
  assetId: z.string().min(1),
  startMs: z.number().int().nonnegative(),
  endMs: z.number().int().positive(),
  sourceHash: z.string().optional(),
}).strict().refine((v) => v.endMs > v.startMs && v.endMs - v.startMs <= 15_000, '音频参考选区必须在 0–15 秒内，且结束晚于开始');
export type AudioSliceSpec = z.infer<typeof audioSliceSpecSchema>;

export const mvShotSchema = z.object({
  takeId: z.string().min(1),
  section: z.string().default(''),
  mode: z.enum(['story', 'performance', 'insert']).default('story'),
  // MV performance normally follows the existing recording; vocal synthesis
  // must be an explicit choice. Optional to preserve stored artifact hashes.
  performanceMode: z.enum(['lip-sync', 'generated-vocal']).optional(),
  performerCharacterId: z.string().trim().min(1).max(128).optional(),
  storyTime: z.string().default('现在'),
  event: z.string().default(''),
  audienceInformation: z.string().default(''),
  startState: z.string().default(''),
  endState: z.string().default(''),
  transition: z.enum(['continuous', 'cut', 'flashback', 'montage']).default('cut'),
  lyrics: z.string().default(''),
}).strict();
export type MvShot = z.infer<typeof mvShotSchema>;

export const H3_SECTION_NAMES = ['subject_definitions', 'summary', 'retention_analysis', 'detailed_description', 'overall_soundscape', 'non_diegetic_music'] as const;
export type H3Sections = Record<typeof H3_SECTION_NAMES[number], string>;

/** Accept historical headings, but always emit exactly the canonical six fields. */
export function parseH3Sections(prompt: string): H3Sections | null {
  const pattern = new RegExp(`^[ \\t]*(?:#{1,3}[ \\t]+)?(${H3_SECTION_NAMES.join('|')})(?=[ \\t:：]|$)[ \\t]*(?::|：)?[ \\t]*(.*)$`, 'gim');
  const matches = [...prompt.matchAll(pattern)];
  if (matches.length !== 6 || matches.some((m, i) => m[1]?.toLowerCase() !== H3_SECTION_NAMES[i])) return null;
  // A preamble cannot silently change reference or temporal semantics.
  if (prompt.slice(0, matches[0]!.index).trim()) return null;
  return Object.fromEntries(matches.map((m, i) => [H3_SECTION_NAMES[i], [m[2], prompt.slice(m.index! + m[0].length, matches[i + 1]?.index ?? prompt.length)].filter(Boolean).join('\n').trim()])) as H3Sections;
}

function normalizeH3OpeningTimestamp(description: string): string {
  // Zero is the initial state, not a cut. Keep every action and later cut intact.
  return description.replace(/(^[ \t]*\[Shot 1\])[ \t]+At[ \t]+(?:local[ \t]+)?(?:0+(?:\.0+)?[ \t]+seconds?|00:00(?:\.0+)?)[ \t]*,[ \t]*/gim, '$1 ');
}

function normalizeH3Description(description: string): string {
  const first = description.match(/\[Shot (\d+)\]/u);
  const prefix = first ? description.slice(0, first.index).trim() : '';
  if (first?.[1] !== '1' || !prefix) return normalizeH3OpeningTimestamp(description);
  const shots = normalizeH3OpeningTimestamp(description.slice(first.index));
  // Keep an invalid nonzero opening visible to the timing audit. Style notes
  // must never hide or repair an authored cut time, shot number, or action.
  if (/^\[Shot 1\]\s+At\s+(?:local\s+)?\d/iu.test(shots)) return `${prefix}\n${shots}`;
  // LLMs sometimes put shared visual notes on the same line before Shot 1.
  // Fold those notes into its paragraph; later shots and timestamps stay intact.
  return `[Shot 1] ${prefix}\n${shots.slice('[Shot 1]'.length).trimStart()}`;
}

export function serializeH3Sections(sections: H3Sections): string {
  const taskTypes = ['keyframe completion', 'reference generation', 'video editing', 'video continuation', 'audio reuse', 'audio reference'];
  const taskBlock = `\\[(?:${taskTypes.join('|')})(?:\\s*\\+\\s*(?:${taskTypes.join('|')}))*\\]`;
  const summary = sections.summary.trim().replace(new RegExp(`^(?:${taskBlock}\\s*)+`), (prefix) => {
    const types = [...new Set([...prefix.matchAll(/\[([^\]]+)\]/g)].flatMap((match) => match[1]!.split('+').map((value) => value.trim())))];
    return `[${types.join(' + ')}] `;
  }).trim();
  const normalized = { ...sections, summary, detailed_description: normalizeH3Description(sections.detailed_description) };
  return H3_SECTION_NAMES.map((name) => `${name}:\n${normalized[name].trim()}`).join('\n\n');
}

export interface H3PromptAudit {
  version: 'h3-audit.v3';
  passed: boolean;
  errors: string[];
  warnings: string[];
}

/** Workflow controls belong to execution metadata, never to a creative brief. */
export function findCreativeExecutionDirective(value: string): string | null {
  const patterns = [
    /\bPLANNING\s+ONLY\b/iu,
    /\b(?:PERFORMANCE\s+)?GENERATION\s+(?:IS\s+)?PAUSED\b/iu,
    /\bHOLD\s*[:—-]\s*(?:do not|pending|until|await|pause)/iu,
    /\b(?:do\s+not|don't)\s+(?:execute|submit|generate|render)\b[^.!?\n]{0,160}\b(?:until|before|approval|clearance|verification|resum)/iu,
    /\b(?:after|awaiting|pending)\s+(?:explicit\s+)?(?:clearance|resumption|approval\s+to\s+(?:generate|submit))/iu,
    /(?:演唱|表演|视频|镜头|任务|节点)(?:生成)?(?:已|仍|继续)?暂停(?:生成|提交|执行)?/u,
    /(?:暂不|暂停|禁止)(?:生成|提交|执行)(?:[，,；;：:\s]|$)/u,
    /(?:程序|校验器|校验规则|部署)(?:已经|已)?(?:修复|上线|更新)/u,
    /(?:不触碰|不要恢复|保留暂停)[^。！？\n]{0,60}(?:分支|节点|任务)/u,
  ];
  return patterns.map(pattern => value.match(pattern)?.[0]).find(Boolean) ?? null;
}

export function auditH3Prompt(prompt: string, input: { imageCount: number; audioCount: number; videoCount?: number; durationSeconds: number; performance?: boolean; performanceMode?: MvShot['performanceMode'] }): H3PromptAudit {
  const errors: string[] = [];
  const warnings: string[] = [];
  const sections = parseH3Sections(prompt);
  if (!sections) errors.push('提示词必须包含顺序正确的六个 H3 字段，且不能有额外前缀');
  if (sections) {
    for (const name of H3_SECTION_NAMES) if (!sections[name]) errors.push(`${name} 不能为空（无内容请明确写 N/A）`);
    for (const name of H3_SECTION_NAMES) {
      const directive = findCreativeExecutionDirective(sections[name]);
      if (directive) errors.push(`${name} 混入执行控制指令：${directive}；请仅在任务执行状态中保存暂停或修复信息`);
    }
    if (!/\[Shot 1\]/.test(sections.detailed_description)) errors.push('detailed_description 缺少 [Shot 1]');
    for (const [kind, count] of [['Picture', input.imageCount], ['Audio', input.audioCount], ['Video', input.videoCount ?? 0]] as const) {
      const tags = [...prompt.matchAll(new RegExp(`<${kind} (\\d+)>`, 'g'))].map((m) => Number(m[1]));
      for (let i = 1; i <= count; i++) if (!tags.includes(i)) errors.push(`缺少实际输入 <${kind} ${i}> 的引用`);
      for (const n of new Set(tags)) if (n < 1 || n > count) errors.push(`<${kind} ${n}> 没有对应的实际输入`);
    }
    const definitions = new Set<string>();
    for (const match of sections.subject_definitions.matchAll(/^\s*<Subject (\d+)>\s+(?:is|are|refers\s+to|represents)\b/gim)) {
      if (definitions.has(match[1]!)) errors.push(`<Subject ${match[1]}> 重复定义；不同人物、场景或道具必须使用独立编号`);
      definitions.add(match[1]!);
    }
    for (const m of prompt.matchAll(/<Subject (\d+)>/g)) if (!definitions.has(m[1]!)) errors.push(`<Subject ${m[1]}> 未定义`);
    for (const id of definitions) if (!sections.detailed_description.includes(`<Subject ${id}>`)) warnings.push(`<Subject ${id}> 未在动作正文中使用，请核实是否多余参考`);
    let previous = 0;
    const shots = [...normalizeH3Description(sections.detailed_description).matchAll(/^\s*\[Shot (\d+)\]([^\n]*)/gm)];
    if (!shots.length) errors.push('镜头段落必须以 [Shot 1] 开头');
    for (const [index, m] of shots.entries()) {
      if (Number(m[1]) !== index + 1) errors.push('Shot 编号必须从 1 连续递增，不得重复或跳号');
      const time = m[2]!.match(/^\s+At (\d{2}):(\d{2}\.\d{3})(?:,|\s)/);
      if (index === 0) { if (/^\s+At\s+(?:local\s+)?\d/i.test(m[2]!)) errors.push('Shot 1 必须从 0 秒开始；后续镜头使用切镜时间'); continue; }
      if (!time) { errors.push(`Shot ${m[1]} 缺少 At MM:SS.mmm 切镜时间`); continue; }
      const t = Number(time[1]) * 60 + Number(time[2]);
      if (Number(time[2]) >= 60 || t <= previous || t >= input.durationSeconds) errors.push(`Shot ${m[1]} 切镜时间越界或不递增`);
      previous = t;
    }
    if (input.performance) {
      if (!input.audioCount) errors.push('表演镜头必须提交真实原曲音频切片');
      if (input.performanceMode === 'generated-vocal') {
        if (!/<Subject \d+>\s*\(S\d+\)/.test(sections.detailed_description)) errors.push('生成歌声的正文缺少人物与声源绑定');
        if (!/<d>\[[^\]]+\][\s\S]+?<\/d>/.test(sections.detailed_description)) errors.push('生成歌声的正文缺少原语言歌词');
      } else {
        // The actor supplies visual articulation, not a new vocal source.
        // Validate a positive mouth-sync instruction rather than requiring
        // speaker IDs, invented lyric transcripts, or copied generated audio.
        const instructions = sections.detailed_description.split(/(?<=[.!?。！？])\s*/u);
        const syncInstruction = instructions.find(line => /<Subject \d+>/.test(line) && /<Audio \d+>/.test(line)
          && /lip[ -]?sync|(?:mouth|lips|lip movements)[^.!?\n]{0,100}(?:sync|match|follow)|(?:sync|match)[^.!?\n]{0,100}(?:mouth|lips)|\bmouths?\b[^.!?\n]{0,180}\b(?:timing|rhythm)\b|对(?:嘴|口)型|口型同步/iu.test(line)
          && !/(?:\b(?:do not|does not|don't|never|no|without|not yet|not)\b|不能|不要|暂不)[^.!?\n]{0,45}(?:lip[ -]?sync|\bmouths?\b|sync|match|对(?:嘴|口)型|口型同步)/iu.test(line));
        if (!syncInstruction) errors.push('对口型正文须明确人物跟随原曲音频同步嘴部动作（Subject 与 Audio 引用）');
      }
    }
  }
  if (/\{\{[^}]*\}\}/.test(prompt)) errors.push('出站提示词残留未解析变量');
  if (prompt.length > 10_000) errors.push('提示词超过 AutoDL 10000 字符限制');
  return { version: 'h3-audit.v3', passed: errors.length === 0, errors: [...new Set(errors)], warnings };
}

export const mvShotPlanningSchema = z.object({
  mode: z.enum(['story', 'performance', 'insert']).optional(),
  storyTime: z.string().trim().min(1).max(120).optional(),
}).strict();
