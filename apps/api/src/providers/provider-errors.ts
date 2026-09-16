import { externalErrorDetail } from '../common/external-request-error.js';

export class ProviderSubmissionUncertainError extends Error {
  constructor(provider: string, options?: ErrorOptions) {
    const detail = externalErrorDetail(options?.cause);
    super(`${provider} 提交结果不确定${detail ? `：${detail}` : ''}。可在画布中放弃本次提交，再修改或重新运行；服务商端任务可能仍在执行。`, options);
    this.name = 'ProviderSubmissionUncertainError';
  }
}
