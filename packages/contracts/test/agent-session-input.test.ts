import { describe, expect, it } from 'vitest';
import {
  agentEventTypeSchema,
  agentQuestionSchema,
  agentSessionAnswerInputSchema,
  agentSessionMessageInputSchema,
  agentSessionSchema,
  createAgentSessionInputSchema,
} from '../src/index.js';

describe('Agent session inputs', () => {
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

  it('carries an AI-authored conversation title and its live rename event', () => {
    const now = '2026-08-28T00:00:00.000Z';
    expect(agentSessionSchema.parse({
      id: 'session-1', projectId: 'project-1', title: '三幕预告片编排', status: 'RUNNING', prompt: '做一条三幕预告片',
      startRevision: 1, finalRevision: null, lease: 1, brainType: 'text', textProviderConfigId: 'provider-1',
      modelId: 'deepseek-v4-pro', reasoningEffort: 'high', warnings: [], errorCode: null, errorMessage: null,
      startedAt: now, finishedAt: null, undoneAt: null, createdAt: now, updatedAt: now,
    })).toMatchObject({ title: '三幕预告片编排' });
    expect(agentEventTypeSchema.parse('session.title')).toBe('session.title');
  });
});
