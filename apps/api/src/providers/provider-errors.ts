export class ProviderSubmissionUncertainError extends Error {
  constructor(provider: string, options?: ErrorOptions) {
    super(`${provider} 提交结果不确定，禁止自动重提`, options);
    this.name = 'ProviderSubmissionUncertainError';
  }
}
