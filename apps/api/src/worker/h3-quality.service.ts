import { Injectable, HttpStatus } from '@nestjs/common';
import { z } from 'zod';
import type { JsonValue } from '../codex/generated/serde_json/JsonValue.js';
import { CodexAgentRuntime } from '../codex/codex-agent-runtime.js';
import { CodexProviderService } from '../agent-providers/codex-provider.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { DomainError } from '../common/domain-error.js';
import { H3_REFERENCE_GUIDE, H3_GUIDE_REVISION } from '../skills/h3-official-guide.js';
const reviewSchema = z.object({ pass: z.boolean(), issues: z.array(z.string()), notes: z.array(z.string()) }).strict();

@Injectable()
export class H3QualityService {
  constructor(private readonly runtime: CodexAgentRuntime, private readonly providers: CodexProviderService, private readonly prisma: PrismaService, private readonly assets: AssetsService) {}
  async review(userId: string, inputHash: string, snapshot: unknown, imageAssetIds: string[]) {
    const cached = await this.prisma.auditLog.findFirst({ where: { userId, action: 'H3_PROMPT_REVIEW', entityType: H3_GUIDE_REVISION, entityId: inputHash }, orderBy: { createdAt: 'desc' } });
    if (cached) return reviewSchema.parse(cached.data);
    const models = await this.providers.models(userId);
    if (!models.some((model) => model.id === 'gpt-6-astra' && model.supportedReasoningEfforts.some((effort) => effort.effort === 'high'))) throw new DomainError('ASTRA_HIGH_UNAVAILABLE', '当前授权账号尚未提供 Astra high，无法完成最终提示词独立审核；未提交付费视频', HttpStatus.CONFLICT);
    const setting = await this.prisma.agentProviderSetting.findUnique({ where: { userId } });
    const threadId = await this.runtime.startThread({ userId, modelId: 'gpt-6-astra', reasoningEffort: 'high', threadMode: 'production-leaf', runtimeProfile: { type: 'chatgpt', proxyUrl: setting?.proxyUrl ?? null }, baseInstructions: '你是独立的 MiniMax H3 最终输入审查员。只能审核已冻结的请求，不能改写它，不能调用工具。' });
    try {
      const imageUrls = await Promise.all(imageAssetIds.map((id) => this.assets.createProviderReference(userId, id)));
      const response = await this.runtime.runTurn({ userId, threadId, reasoningEffort: 'high', outputSchema: z.toJSONSchema(reviewSchema) as JsonValue, imageUrls,
        message: `审核下面真正要提交的 H3 请求与附带的实际图片。检查引用和主体对应、动作可执行性、人物道具的连续状态、镜头与时长、原曲选区与歌词/歌手绑定、重复约束及语义矛盾。图片依次对应 Picture 编号。只把会影响生成的明确问题列入 issues，不以个人风格偏好阻塞。pass 只有在 issues 为空时才能为 true。音频波形内容和生成后口型不在此文本/图片审查的能力内，不能声称已验证。返回 JSON。\n\n官方规则：\n${H3_REFERENCE_GUIDE}\n\n冻结输入：\n${JSON.stringify(snapshot)}` });
      if (response.status !== 'completed') throw new DomainError('H3_REVIEW_INTERRUPTED', response.error ?? '最终提示词审核未完成');
      let result: z.infer<typeof reviewSchema>;
      try { result = reviewSchema.parse(JSON.parse(response.text)); } catch { throw new DomainError('H3_REVIEW_INVALID', '审核未返回有效结构，不提交视频'); }
      result.pass = result.pass && result.issues.length === 0;
      await this.prisma.auditLog.create({ data: { userId, action: 'H3_PROMPT_REVIEW', entityType: H3_GUIDE_REVISION, entityId: inputHash, data: result } });
      return result;
    } finally {
      await this.runtime.detachThreadTree(userId, threadId).catch(() => undefined);
    }
  }
}
