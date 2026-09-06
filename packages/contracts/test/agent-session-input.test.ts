import { describe, expect, it } from 'vitest';
import {
  agentEventTypeSchema,
  agentQuestionSchema,
  agentQuestionDraftSchema,
  agentSessionAnswerInputSchema,
  agentSessionMessageInputSchema,
  agentSessionSchema,
  createAgentSessionInputSchema,
} from '../src/index.js';

describe('Agent session inputs', () => {
  it('allows a story draft to reference its artifact while persisted questions still require a full proposal', () => {
    const draft = { purpose: 'story-approval', storyArtifactId: 'story-1', header: '确认故事', question: '按原稿继续？', options: [
      { label: '确认', description: '进入制作', action: 'approve' }, { label: '修改', description: '调整故事', action: 'revise' },
    ] };
    expect(agentQuestionDraftSchema.safeParse(draft).success).toBe(true);
    expect(agentQuestionDraftSchema.safeParse({ ...draft, purpose: 'clarification' }).success).toBe(false);
    expect(agentQuestionDraftSchema.safeParse({ ...draft, options: [draft.options[0]] }).success).toBe(false);
    expect(agentQuestionSchema.safeParse({ ...draft, id: 'question', options: draft.options.map((option, index) => ({ ...option, id: `o${index}` })) }).success).toBe(false);
  });
  it('accepts model token-usage events in the ordered Agent stream', () => {
    expect(agentEventTypeSchema.parse('agent.usage')).toBe('agent.usage');
  });

  it('accepts a Responses text-model brain and normalized node references', () => {
    expect(createAgentSessionInputSchema.parse({
      prompt: '围绕 @开场 继续编排',
      brain: {
        type: 'text',
        textProviderConfigId: 'provider-1',
        modelId: 'deepseek-v4-pro',
        reasoningEffort: 'high',
      },
      referencedNodeIds: ['node-1'],
    })).toEqual({
      prompt: '围绕 @开场 继续编排',
      brain: {
        type: 'text',
        textProviderConfigId: 'provider-1',
        modelId: 'deepseek-v4-pro',
        reasoningEffort: 'high',
      },
      referencedNodeIds: ['node-1'],
    });
  });

  it('defaults existing clients to Codex and no references', () => {
    expect(createAgentSessionInputSchema.parse({ prompt: '编排画布' })).toMatchObject({
      brain: { type: 'codex' }, referencedNodeIds: [],
    });
    expect(agentSessionMessageInputSchema.parse({ message: '调整节奏' })).toMatchObject({ referencedNodeIds: [] });
  });

  it('limits alignment questions to 1–4 choices and accepts either a choice or free text', () => {
    const question = {
      id: 'question-1',
      header: '时长对齐',
      question: '你期望成片大约多长？',
      options: [
        { id: 'option-1', label: '15 秒', description: '节奏紧凑，适合短广告' },
        { id: 'option-2', label: '30 秒', description: '保留完整的三段式叙事' },
      ],
    };

    const fourChoiceQuestion = {
      ...question,
      options: [
        ...question.options,
        { id: 'option-3', label: '45 秒', description: '适合更完整的情节推进' },
        { id: 'option-4', label: '60 秒', description: '适合多场景叙事' },
      ],
    };

    expect(agentQuestionSchema.parse(fourChoiceQuestion)).toEqual(fourChoiceQuestion);
    expect(agentQuestionSchema.safeParse({ ...question, options: [] }).success).toBe(false);
    expect(agentQuestionSchema.safeParse({
      ...fourChoiceQuestion,
      options: [...fourChoiceQuestion.options, question.options[0]],
    }).success).toBe(false);
    expect(agentSessionAnswerInputSchema.parse({ questionId: 'question-1', kind: 'option', optionId: 'option-2' })).toEqual({
      questionId: 'question-1', kind: 'option', optionId: 'option-2',
    });
    expect(agentSessionAnswerInputSchema.parse({ questionId: 'question-1', kind: 'text', text: '我想做 45 秒的版本' })).toEqual({
      questionId: 'question-1', kind: 'text', text: '我想做 45 秒的版本',
    });
  });

  it('carries a structured story proposal in an approval question', () => {
    const approvalQuestion = {
      id: 'question-story-1',
      purpose: 'story-approval',
      header: '确认剧本方案',
      question: '这个故事方向是否可以进入画布制作？',
      proposal: {
        title: '神秘快递',
        logline: '白白误以为快递里藏着危险，最后发现是朋友准备的减脂玩笑。',
        durationSeconds: 30,
        aspectRatio: '9:16',
        characters: [{ name: '白白', role: '主角', goal: '安全打开来历不明的快递' }],
        conflict: '白白越谨慎，快递盒表现得越像危险物。',
        stakes: '如果判断错误，白白可能当众出糗。',
        beats: [
          { timecode: '0–5s', action: '发现写着严禁打开的快递', purpose: '建立悬念' },
          { timecode: '5–22s', action: '全副武装拆箱，异动不断升级', purpose: '升级冲突并铺垫反转' },
          { timecode: '22–30s', action: '弹出胡萝卜并揭示减脂玩笑', purpose: '完成反转与笑点回收' },
        ],
        ending: '白白试图藏起薯片，胡萝卜玩具发出警报声，尴尬定格。',
        dialogueNotes: '以动作喜剧为主，只保留便签文字和结尾短促反应。',
        productionNotes: ['单一客厅主场景', '快递盒和弹簧胡萝卜需要跨镜一致'],
      },
      options: [
        { id: 'approve', label: '确认制作', description: '按这个故事进入资产和镜头规划', action: 'approve' },
        { id: 'revise', label: '继续修改', description: '根据我的补充继续打磨剧本', action: 'revise' },
      ],
    };

    expect(agentQuestionSchema.parse(approvalQuestion)).toEqual(approvalQuestion);
    expect(agentQuestionSchema.safeParse({ ...approvalQuestion, proposal: undefined }).success).toBe(false);
  });

  it('requires explicit approve and decline choices for third-party lyrics lookup', () => {
    const question = {
      id: 'question-lyrics-1',
      purpose: 'lyrics-lookup',
      header: '检索歌词时间轴',
      question: '是否把曲名、歌手、专辑和时长发送给 LRCLIB、LrcAPI 与网易云音乐检索同步歌词？',
      options: [
        { id: 'approve', label: '同意检索', description: '联网查找候选 LRC/SRT', action: 'approve' },
        { id: 'decline', label: '暂不检索', description: '按待音频落位的预案继续', action: 'revise' },
      ],
    };

    expect(agentQuestionSchema.parse(question)).toEqual(question);
    expect(agentQuestionSchema.safeParse({ ...question, options: question.options.slice(0, 1) }).success).toBe(false);
  });

  it('carries an AI-authored conversation title and its live rename event', () => {
    const now = '2026-08-28T00:00:00.000Z';
    expect(agentSessionSchema.parse({
      id: 'session-1', projectId: 'project-1', canvasId: 'canvas-1', title: '三幕预告片编排', status: 'RUNNING', prompt: '做一条三幕预告片',
      startRevision: 1, startSettingsRevision: 0, finalRevision: null, finalSettingsRevision: null, lease: 1, brainType: 'text', textProviderConfigId: 'provider-1',
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    })).toMatchObject({ title: '三幕预告片编排' });
    expect(agentEventTypeSchema.parse('session.title')).toBe('session.title');
  });
});
