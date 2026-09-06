import { HttpStatus } from '@nestjs/common';
import { DomainError } from '../common/domain-error.js';
import { findCreativeExecutionDirective } from '@uvb/contracts';

// These are workflow commands, not screen action. In particular, an actor may
// hold a lamp or pause while walking; neither is an execution instruction.
const executionPatterns = [
  /(?:程序|系统|服务|接口|工具|代码|校验器|上下文(?:压缩|裁剪)?|(?:智能体|Agent)压缩).{0,24}(?:修复|部署|更新|超限|故障)/iu,
  /(?:暂停|停止|暂缓|等待|恢复|解除).{0,18}(?:生成|提交|排队|维护|程序|任务|执行|制作)|(?:生成|提交|执行|制作).{0,18}(?:暂停|停止|等待|暂缓)/u,
  /(?:不|勿|不要|不能|尚未|未|先不).{0,12}(?:重提|提交|调用|重试|重新生成)|(?:提交|扣费|远端任务).{0,24}(?:不确定|超时|核清|核实|重复)|(?:等待|待).{0,20}(?:放行|解锁|初审|验收)/u,
  /\bHOLD\s*:|\bon\s+hold\b|\bafter\s+clearance\b|\b(?:do\s+not|don't|must\s+not|not\s+yet)\s+(?:re)?submit\b/iu,
  /\b(?:pause|suspend|resume|stop|defer)\s+(?:the\s+)?(?:generation|submission|queue|execution|workflow)\b|\b(?:validator|software|deployment).{0,30}(?:repair|update|pending)\b/iu,
  /\b(?:do\s+not|don't|must\s+not)\s+generate\s+(?:or\s+resubmit|this\s+(?:clip|node|video)|until|before)\b/iu,
];

export function isProductionExecutionInstruction(text: string): boolean {
  return executionPatterns.some(pattern => pattern.test(text));
}

export interface ProductionDirectiveContext {
  /** Read-only compatibility input; only its creative clauses reach authors. */
  userFeedback?: string[] | undefined;
  creativeDirectives?: string[] | undefined;
  executionControl?: { instructions: string[] } | undefined;
}

/** Original messages remain in AgentEvent. Reconstruct both lanes on resume. */
export function splitProductionDirectives(messages: string[]): { creativeDirectives: string[]; executionControl: { instructions: string[] } } {
  const creativeDirectives: string[] = [];
  const instructions: string[] = [];
  for (const message of messages) {
    const creative: string[] = [];
    // Preserve an ordinary creative question/answer verbatim. Split only mixed
    // messages, and never drop the user's original from the durable event log.
    if (!isProductionExecutionInstruction(message)) { creativeDirectives.push(message); continue; }
    for (const clause of message.split(/(?<=[。；;\n，,])/u)) {
      if (!clause.trim()) continue;
      (isProductionExecutionInstruction(clause) ? instructions : creative).push(clause.trim());
    }
    if (creative.length) creativeDirectives.push(creative.join(' '));
  }
  return { creativeDirectives: [...new Set(creativeDirectives)].slice(-6), executionControl: { instructions: [...new Set(instructions)].slice(-12) } };
}

export function appendProductionDirectives(context: ProductionDirectiveContext, message: string): void {
  const split = splitProductionDirectives([...(context.creativeDirectives ?? context.userFeedback ?? []), message]);
  context.creativeDirectives = split.creativeDirectives;
  context.userFeedback = split.creativeDirectives;
  context.executionControl = { instructions: [...new Set([...(context.executionControl?.instructions ?? []), ...split.executionControl.instructions])].slice(-12) };
}

/** Fail at the author validation tool, before a contaminated draft is stored. */
export function assertCreativeProductionContent(value: unknown, path = 'content'): void {
  if (typeof value === 'string') {
    if (findCreativeExecutionDirective(value)) throw new DomainError('PRODUCTION_OPERATIONAL_CONTENT',
      `${path} 含有生成暂停、维护或提交控制。请将操作状态留在导演执行控制中，只在此字段保留画面、声音或创作事实；不要改写其他内容。`, HttpStatus.UNPROCESSABLE_ENTITY, { targetPath: path });
    return;
  }
  if (Array.isArray(value)) { value.forEach((entry, index) => assertCreativeProductionContent(entry, `${path}.${index}`)); return; }
  if (value && typeof value === 'object') for (const [key, entry] of Object.entries(value)) assertCreativeProductionContent(entry, `${path}.${key}`);
}
