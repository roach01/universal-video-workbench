import { Injectable } from '@nestjs/common';
import { ImageProviderConfigsService } from '../image-provider-configs/image-provider-configs.service.js';
import { ApiMartService, type ImageSubmission } from './apimart.service.js';
import { OpenAiImagesService } from './openai-images.service.js';

export interface ConfiguredImageSubmission extends ImageSubmission {
  providerConfigId?: string;
  modelId?: string;
}

@Injectable()
export class ImageProviderService {
  constructor(
    private readonly configs: ImageProviderConfigsService,
    private readonly apiMart: ApiMartService,
    private readonly openAi: OpenAiImagesService,
  ) {}

  async submit(input: ConfiguredImageSubmission, onSubmitting?: (provider: string) => Promise<void>) {
    const connection = await this.configs.resolve(input.providerConfigId, input.modelId);
    await onSubmitting?.(connection.name);
    if (connection.protocol === 'apimart-async') return this.apiMart.submit(input, connection);
    return this.openAi.generate(connection, input);
  }

  async poll(taskId: string, shouldContinue: (() => Promise<boolean>) | undefined, input: Pick<ConfiguredImageSubmission, 'providerConfigId' | 'modelId'>) {
    const connection = await this.configs.resolve(input.providerConfigId, input.modelId);
    return this.apiMart.poll(taskId, shouldContinue, connection);
  }

  downloadResult(resultUrl: string) {
    return this.apiMart.downloadResult(resultUrl);
  }
}
