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
  apiTokens: string[];
  release?: () => void;
}

@Injectable()
export class AutoDlConfigService {
  private readonly inFlight = new Map<string, number>();
  private readonly roundRobinIndex = new Map<string, number>();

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
    const tokens = this.extractTokens(input);
    if (!current && tokens.length === 0) {
      throw new DomainError('AUTODL_TOKEN_REQUIRED', '首次配置 AutoDL 时必须填写 Token', HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const serialized = tokens.length === 1 ? tokens[0] : (tokens.length > 1 ? JSON.stringify(tokens) : null);
    const encrypted = serialized ? this.credentials.encrypt(serialized) : null;
    const config = await this.prisma.autoDlConfig.upsert({
      where: { userId },
      create: {
        userId,
        apiTokenCiphertext: encrypted!.ciphertext,
        apiTokenIv: encrypted!.iv,
        apiTokenAuthTag: encrypted!.authTag,
        apiTokenHint: this.formatKeyHint(tokens),
        enabled: input.enabled,
      },
      update: {
        enabled: input.enabled,
        ...(encrypted ? {
          apiTokenCiphertext: encrypted.ciphertext,
          apiTokenIv: encrypted.iv,
          apiTokenAuthTag: encrypted.authTag,
          apiTokenHint: this.formatKeyHint(tokens),
        } : {}),
      },
    });
    return this.toDto(config, tokens.length > 0 ? tokens : undefined);
  }

  async test(userId: string, input: TestAutoDlConnectionInput) {
    const inputTokens = this.extractTokens(input);
    const tokensToTest = inputTokens.length > 0
      ? inputTokens
      : (await this.resolve(userId, false)).apiTokens;

    const firstToken = tokensToTest[0];
    if (!firstToken) {
      throw new DomainError('AUTODL_TOKEN_REQUIRED', '尚未配置 AutoDL Token', HttpStatus.BAD_REQUEST);
    }

    if (tokensToTest.length === 1) {
      return this.provider.testConnection(firstToken);
    }

    for (let i = 0; i < tokensToTest.length; i++) {
      const token = tokensToTest[i]!;
      try {
        await this.provider.testConnection(token);
      } catch (err: unknown) {
        const errorMsg = err instanceof DomainError ? err.message : (err instanceof Error ? err.message : '连接失败');
        throw new DomainError(
          'AUTODL_CONNECTION_FAILED',
          `第 ${i + 1} 个 Token 验证失败（${this.keyHint(token)}）：${errorMsg}`,
          HttpStatus.BAD_GATEWAY,
        );
      }
    }

    return {
      ok: true as const,
      message: `全部 ${tokensToTest.length} 个 AutoDL Token 均有效`,
    };
  }

  async resolve(userId: string, requireEnabled = true): Promise<AutoDlConnection> {
    const config = await this.prisma.autoDlConfig.findUnique({ where: { userId } });
    if (!config || (requireEnabled && !config.enabled)) {
      throw new DomainError('AUTODL_NOT_CONFIGURED', config ? 'AutoDL 已停用' : '尚未配置 AutoDL Token', HttpStatus.SERVICE_UNAVAILABLE);
    }
    const tokens = this.decryptTokens(config);
    if (!tokens.length) {
      throw new DomainError('AUTODL_NOT_CONFIGURED', '尚未配置 AutoDL Token', HttpStatus.SERVICE_UNAVAILABLE);
    }

    const selectedToken = this.pickLoadBalancedToken(userId, tokens);
    this.inFlight.set(selectedToken, (this.inFlight.get(selectedToken) ?? 0) + 1);

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const count = (this.inFlight.get(selectedToken) ?? 1) - 1;
      if (count <= 0) {
        this.inFlight.delete(selectedToken);
      } else {
        this.inFlight.set(selectedToken, count);
      }
    };

    return {
      apiToken: selectedToken,
      apiTokens: tokens,
      release,
    };
  }

  async remove(userId: string): Promise<void> {
    const deleted = await this.prisma.autoDlConfig.deleteMany({ where: { userId } });
    if (!deleted.count) throw new DomainError('AUTODL_NOT_CONFIGURED', '尚未配置 AutoDL', HttpStatus.NOT_FOUND);
  }

  private pickLoadBalancedToken(userId: string, tokens: string[]): string {
    const fallback = tokens[0]!;
    if (tokens.length <= 1) return fallback;

    let minInFlight = Infinity;
    for (const token of tokens) {
      const active = this.inFlight.get(token) ?? 0;
      if (active < minInFlight) {
        minInFlight = active;
      }
    }

    const candidates = tokens.filter((t) => (this.inFlight.get(t) ?? 0) === minInFlight);
    const rr = this.roundRobinIndex.get(userId) ?? 0;
    const selected = candidates[rr % candidates.length] ?? fallback;
    this.roundRobinIndex.set(userId, (rr + 1) % 1_000_000);

    return selected;
  }

  private extractTokens(input: { apiToken?: string | undefined; apiTokens?: string[] | undefined }): string[] {
    const raw: string[] = [];
    if (Array.isArray(input.apiTokens)) {
      raw.push(...input.apiTokens);
    }
    if (typeof input.apiToken === 'string') {
      raw.push(...input.apiToken.split(/[\r\n,;]+/));
    }
    const cleaned = raw.map((t) => t.trim()).filter((t) => t.length > 0);
    return [...new Set(cleaned)];
  }

  private decryptTokens(config: AutoDlConfig): string[] {
    const decrypted = this.credentials.decrypt({
      ciphertext: config.apiTokenCiphertext,
      iv: config.apiTokenIv,
      authTag: config.apiTokenAuthTag,
    });
    try {
      const parsed = JSON.parse(decrypted);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((t) => typeof t === 'string')) {
        const list = parsed.map((t) => t.trim()).filter(Boolean);
        if (list.length > 0) return list;
      }
      if (typeof parsed === 'string' && parsed.trim()) {
        return [parsed.trim()];
      }
    } catch {
      // not json
    }
    return [decrypted.trim()];
  }

  private toDto(config: AutoDlConfig, tokens?: string[]) {
    let decryptedTokens: string[];
    try {
      decryptedTokens = tokens ?? this.decryptTokens(config);
    } catch {
      decryptedTokens = [];
    }
    return {
      id: config.id,
      apiTokenHint: config.apiTokenHint,
      apiTokenHints: decryptedTokens.map((t) => this.keyHint(t)),
      tokenCount: Math.max(1, decryptedTokens.length),
      enabled: config.enabled,
      models: Object.keys(AUTO_DL_MODEL_CAPABILITIES) as Array<keyof typeof AUTO_DL_MODEL_CAPABILITIES>,
      createdAt: config.createdAt.toISOString(),
      updatedAt: config.updatedAt.toISOString(),
    };
  }

  private formatKeyHint(tokens: string[]): string {
    const firstToken = tokens[0];
    if (!firstToken) return '';
    const first = this.keyHint(firstToken);
    if (tokens.length === 1) return first;
    return `${first} (+${tokens.length - 1})`;
  }

  private keyHint(value: string): string {
    return `••••${value.slice(-4)}`;
  }
}
