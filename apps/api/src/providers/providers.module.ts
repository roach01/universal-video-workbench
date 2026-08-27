import { Module } from '@nestjs/common';
import { ImageProviderConfigsModule } from '../image-provider-configs/image-provider-configs.module.js';
import { ApiMartService } from './apimart.service.js';
import { ComfyUiService } from './comfyui.service.js';
import { ImageProviderService } from './image-provider.service.js';
import { OpenAiImagesService } from './openai-images.service.js';
import { TextProviderCredentialsService } from './text-provider-credentials.service.js';
import { TextProviderService } from './text-provider.service.js';

@Module({
  imports: [ImageProviderConfigsModule],
  providers: [ApiMartService, OpenAiImagesService, ImageProviderService, ComfyUiService, TextProviderCredentialsService, TextProviderService],
  exports: [ImageProviderService, ComfyUiService, TextProviderCredentialsService, TextProviderService],
})
export class ProvidersModule {}
