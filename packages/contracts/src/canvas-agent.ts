import { z } from 'zod';

export const codexProviderPreferencesInputSchema = z.object({ modelId: z.string().min(1), reasoningEffort: z.string().min(1) });
export type CodexProviderPreferencesInput = z.infer<typeof codexProviderPreferencesInputSchema>;
export const agentProxyInputSchema = z.object({ proxyUrl: z.string().url().refine(value => ['http:', 'https:', 'socks5:', 'socks5h:'].includes(new URL(value).protocol)).nullable() });
export type AgentProxyInput = z.infer<typeof agentProxyInputSchema>;
export interface CodexModel {
  id: string; displayName: string; description: string; isDefault: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: Array<{ effort: string; description: string }>;
  inputModalities?: string[];
}
export interface CodexProviderStatus {
  state: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED' | 'ERROR';
  account: { email: string | null; plan: string } | null;
  login: { id: string; method: 'browser' | 'device-code'; authUrl?: string; verificationUrl?: string; userCode?: string } | null;
  preferences: CodexProviderPreferencesInput | null;
  proxyUrl: string | null;
  issue: string | null;
}
export const canvasAgentBrainSchema = z.object({
  provider: z.enum(['codex', 'deepseek']),
  modelId: z.string().min(1).max(255),
  reasoningEffort: z.string().min(1).max(32),
  providerConfigId: z.string().min(1).optional(),
}).strict();
export type CanvasAgentBrain = z.infer<typeof canvasAgentBrainSchema>;
export const canvasAgentSettingsSchema = z.object({ brain: canvasAgentBrainSchema }).strict();
export interface CanvasAgentSettings { brain: CanvasAgentBrain | null }
export const createCanvasAgentSessionSchema = z.object({
  projectId: z.string().min(1), canvasId: z.string().min(1), brain: canvasAgentBrainSchema,
}).strict();
export const canvasAgentMessageSchema = z.object({
  text: z.string().trim().min(1).max(40_000),
  selectedNodeIds: z.array(z.string().min(1)).max(500).default([]),
}).strict();
export const canvasAgentAnswerSchema = z.object({ answers: z.record(z.string(), z.object({ answers: z.array(z.string()).min(1) }).strict()) }).strict();
export interface CanvasAgentQuestion {
  id: string; threadId: string; status: string;
  questions: Array<{ id: string; header: string; question: string; isOther: boolean; isSecret: boolean; options: Array<{ label: string; description: string }> | null }>;
}
export interface CanvasAgentSessionDto {
  id: string; title: string; canvasId: string; projectId: string; status: string; brain: CanvasAgentBrain;
  createdAt: string; updatedAt: string;
  questions: CanvasAgentQuestion[];
  threads: Array<{ id: string; parentThreadId: string | null; name: string | null; status: string }>;
}
export interface CanvasAgentEventDto { id: number; type: string; threadId: string | null; data: Record<string, unknown>; createdAt: string }
