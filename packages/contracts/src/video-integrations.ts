import { z } from 'zod';

export const externalVideoProviderSchema = z.enum(['wan', 'libtv', 'scail']);
export type ExternalVideoProvider = z.infer<typeof externalVideoProviderSchema>;
export const videoIntegrationOptionsSchema = z.object({
  model: z.string().max(200).optional(),
  mode: z.string().max(100).optional(),
  parameters: z.record(z.string().max(100), z.union([z.string().max(20000), z.number().finite(), z.boolean()])).default({}),
  references: z.record(z.string(), z.object({
    role: z.enum(['reference', 'first-frame', 'last-frame', 'source-video']).default('reference'),
    start: z.number().nonnegative().optional(),
    end: z.number().positive().optional(),
  })).default({}),
});
export type VideoIntegrationOptions = z.infer<typeof videoIntegrationOptionsSchema>;
export type VideoParameter = {
  key: string; label: string; default?: string | number | boolean;
  options?: Array<{ value: string | number | boolean; label: string }>;
  min?: number; max?: number; step?: number; type?: 'boolean' | 'number' | 'text'; description?: string;
};
export type VideoModelDetail = {
  id: string; name: string; modes: string[]; fields: Record<string, VideoParameter[]>;
  pricingRule?: string; schema?: Record<string, unknown>;
};
export type VideoIntegrationStatus = {
  provider: ExternalVideoProvider; available: boolean; message: string; version?: string; credits?: number;
};
export type VideoQuote = { amount: number | null; unit: 'credits' | 'CNY'; message: string; pricingRule?: string };
export const scailConfigInputSchema = z.object({
  baseUrl: z.string().url().refine(value => { const u = new URL(value); return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash; }),
  token: z.string().startsWith('scail_pat_').max(2000).optional(),
  enabled: z.boolean(),
});
export const scailParametersSchema = z.object({
  short_side: z.number().int().min(64).max(4096).default(720),
  fps: z.union([z.literal(24), z.literal(30), z.literal(60)]).default(24),
  seed: z.string().regex(/^\d+$/).refine(v => BigInt(v) <= 9223372036854775807n).optional(),
  steps: z.number().int().min(1).max(100).default(4),
  cfg_scale: z.number().min(0).max(30).default(1),
  window_frames: z.number().int().min(25).max(1025).refine(n => (n - 1) % 4 === 0).default(77),
  skip_leading_frames: z.number().int().nonnegative().default(0),
  max_subjects: z.number().int().min(1).max(20).default(5),
  reference_prompt: z.string().trim().min(1).default('person'),
  video_prompt: z.string().trim().min(1).default('person'),
  negative_prompt: z.string().default(''),
  enable_sliding_window: z.boolean().default(true),
});
