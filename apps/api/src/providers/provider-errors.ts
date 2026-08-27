import { externalErrorDetail } from '../common/external-request-error.js';

export class ProviderSubmissionUncertainError extends Error {
  constructor(provider: string, options?: ErrorOptions) {
    const detail = externalErrorDetail(options?.cause);
    super(`${provider} 提交结果不确定${detail ? `：${detail}` : ''}。解决办法：先到 Provider 控制台核对任务和扣费状态；确认没有创建任务后再手动重试。`, options);
    this.name = 'ProviderSubmissionUncertainError';
  }
}
