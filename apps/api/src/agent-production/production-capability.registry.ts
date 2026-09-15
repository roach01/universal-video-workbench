import { Injectable } from '@nestjs/common';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  productionProviderCapabilitySchema,
  type ProductionProviderCapability,
} from '@uvb/contracts';
import { hashProductionValue } from './production-hash.js';

@Injectable()
export class ProductionCapabilityRegistry {
  list(): ProductionProviderCapability[] {
    const autoDl = Object.entries(AUTO_DL_MODEL_CAPABILITIES).map(([modelId, capability]) => productionProviderCapabilitySchema.parse({
      provider: 'autodl',
      modelId,
      revision: 'autodl-contract.v2-ref2va-frame-anchors',
      minDurationMs: capability.minDurationSeconds * 1_000,
      maxDurationMs: capability.maxDurationSeconds * 1_000,
      supportedDurationMs: null,
      aspectRatios: capability.aspectRatios,
      resolutions: capability.resolutions,
      maxImages: capability.maxImages,
      maxVideos: 0,
      maxAudio: capability.maxAudio,
      imageRequired: capability.imageRequired,
      referenceRoles: ['style', 'subject', 'scene', 'keyframe', 'first-frame', 'audio'],
      // Official H3 Ref2VA guide §2.2/§5.3: Picture inputs can anchor either
      // endpoint through the prompt, without separate transport fields.
      promptFirstFrame: true,
      promptLastFrame: true,
      strictFirstFrame: false,
      strictLastFrame: false,
      motionReference: false,
      audioContinuation: false,
      mediaOrdering: 'EDGE_ORDER',
    }));
    return [
      productionProviderCapabilitySchema.parse({
        provider: 'comfyui',
        modelId: 'configured-workflow',
        revision: 'comfyui-dynamic-inputs.v2-ref2va-frame-anchors',
        minDurationMs: 5_000,
        maxDurationMs: 15_000,
        supportedDurationMs: null,
        aspectRatios: ['16:9', '9:16', '1:1', '4:3', '3:4', '3:2', '2:3', '21:9'],
        resolutions: ['480p', '720p', '768p', '1080p'],
        maxImages: 9,
        maxVideos: 9,
        maxAudio: 3,
        imageRequired: false,
        referenceRoles: ['style', 'subject', 'scene', 'keyframe', 'first-frame', 'motion', 'audio'],
        promptFirstFrame: true,
        promptLastFrame: true,
        strictFirstFrame: false,
        strictLastFrame: false,
        motionReference: true,
        audioContinuation: false,
        mediaOrdering: 'EDGE_ORDER',
      }),
      ...autoDl,
    ];
  }

  revision(): string {
    return `production-capabilities.v1:${hashProductionValue(this.list()).slice(0, 16)}`;
  }

  find(provider: ProductionProviderCapability['provider'], modelId: string): ProductionProviderCapability | null {
    return this.list().find((capability) => capability.provider === provider
      && (capability.modelId === modelId || capability.modelId === 'configured-workflow')) ?? null;
  }
}
