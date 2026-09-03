import { HttpStatus, Injectable } from '@nestjs/common';
import type { AutoDlConfig } from '@prisma/client';
import {
  AUTO_DL_MODEL_CAPABILITIES,
  type TestAutoDlConnectionInput,
  type UpdateAutoDlConfigInput,
} from '@uvb/contracts';
import { DomainError } from '../common/domain-error.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AutoDlService } from '../providers/autodl.service.js';
import { TextProviderCredentialsService } from '../providers/text-provider-credentials.service.js';

export interface AutoDlConnection {
  apiToken: string;
}

@Injectable()
export class AutoDlConfigService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentials: TextProviderCredentialsService,
    private readonly provider: AutoDlService,
  ) {}

  async get(userId: string) {
    const config = await this.prisma.autoDlConfig.findUnique({ where: { userId } });
    return config ? this.toDto(config) : null;
  }

  async update(userId: string, input: UpdateAutoDlConfigInput) {
    const current = await this.prisma.autoDlConfig.findUnique({ where: { userId } });
    if (!current && !input.apiToken) {
      throw new DomainError('AUTODL_TOKEN_REQUIRED', '首次配置 AutoDL 时必须填写 Token', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const encrypted = input.apiToken ? this.credentials.encrypt(input.apiToken) : null;
    const config = await this.prisma.autoDlConfig.upsert({
      where: { userId },
      create: {
        userId,
        apiTokenCiphertext: encrypted!.ciphertext,
        apiTokenIv: encrypted!.iv,
        apiTokenAuthTag: encrypted!.authTag,
        apiTokenHint: this.keyHint(input.apiToken!),
        enabled: input.enabled,
      },
      update: {
        enabled: input.enabled,
        ...(encrypted ? {
          apiTokenCiphertext: encrypted.ciphertext,
          apiTokenIv: encrypted.iv,
          apiTokenAuthTag: encrypted.authTag,
          apiTokenHint: this.keyHint(input.apiToken!),
        } : {}),
      },
    });
    return this.toDto(config);
  }

  async test(userId: string, input: TestAutoDlConnectionInput) {
    const apiToken = input.apiToken ?? (await this.resolve(userId, false)).apiToken;
    return this.provider.testConnection(apiToken);
  }

  async resolve(userId: string, requireEnabled = true): Promise<AutoDlConnection> {
    const config = await this.prisma.autoDlConfig.findUnique({ where: { userId } });
    if (!config || (requireEnabled && !config.enabled)) {
      throw new DomainError('AUTODL_NOT_CONFIGURED', config ? 'AutoDL 已停用' : '尚未配置 AutoDL Token', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return {
      apiToken: this.credentials.decrypt({
        ciphertext: config.apiTokenCiphertext,
        iv: config.apiTokenIv,
        authTag: config.apiTokenAuthTag,
      }),
    };
  }

  async remove(userId: string): Promise<void> {
    const deleted = await this.prisma.autoDlConfig.deleteMany({ where: { userId } });
    if (!deleted.count) throw new DomainError('AUTODL_NOT_CONFIGURED', '尚未配置 AutoDL', HttpStatus.NOT_FOUND);
  }

  private toDto(config: AutoDlConfig) {
    return {
      id: config.id,
      apiTokenHint: config.apiTokenHint,
      enabled: config.enabled,
      models: Object.keys(AUTO_DL_MODEL_CAPABILITIES) as Array<keyof typeof AUTO_DL_MODEL_CAPABILITIES>,
      createdAt: config.createdAt.toISOString(),
      updatedAt: config.updatedAt.toISOString(),
    };
  }

  private keyHint(value: string): string {
    return `••••${value.slice(-4)}`;
  }
}
