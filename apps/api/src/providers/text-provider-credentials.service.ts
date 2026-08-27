import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment.js';

export interface EncryptedCredential {
  ciphertext: string;
  iv: string;
  authTag: string;
}

@Injectable()
export class TextProviderCredentialsService {
  private readonly key: Buffer;

  constructor(config: ConfigService<Environment, true>) {
    const configured = config.getOrThrow('TEXT_PROVIDER_ENCRYPTION_KEY');
    if (configured) {
      const decoded = Buffer.from(configured, 'base64');
      if (decoded.length !== 32) throw new Error('TEXT_PROVIDER_ENCRYPTION_KEY 必须是 32 字节 Base64 字符串');
      this.key = decoded;
      return;
    }
    if (config.getOrThrow('NODE_ENV') === 'production') throw new Error('生产环境必须配置 TEXT_PROVIDER_ENCRYPTION_KEY');
    this.key = createHash('sha256').update(`${config.getOrThrow('JWT_ACCESS_SECRET')}:text-provider-development`).digest();
  }

  encrypt(value: string): EncryptedCredential {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return {
      ciphertext: ciphertext.toString('base64'),
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
    };
  }

  decrypt(input: EncryptedCredential): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(input.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(input.authTag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, 'base64')), decipher.final()]).toString('utf8');
  }
}
