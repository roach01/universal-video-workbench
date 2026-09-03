import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type User } from '@prisma/client';
import {
  projectProductionContextSchema,
  sceneProductionContextSchema,
  type LoginInput,
  type RegisterInput,
} from '@uvb/contracts';
import argon2 from 'argon2';
import ms from 'ms';
import { nanoid } from 'nanoid';
import { DomainError } from '../common/domain-error.js';
import type { Environment } from '../config/environment.js';
import { PrismaService } from '../prisma/prisma.service.js';

const emptyGraph = { nodes: [], edges: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 } };

interface RefreshPayload {
  sub: string;
  sid: string;
  type: 'refresh';
}

interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  role: 'ADMIN' | 'USER';
  createdAt: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService<Environment, true>,
  ) {}

  async register(input: RegisterInput): Promise<AuthTokens> {
    const existing = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (existing) throw new DomainError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册', HttpStatus.CONFLICT);

    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    const userCount = await this.prisma.user.count();
    let user: Pick<User, 'id' | 'email' | 'displayName' | 'role' | 'createdAt'>;
    try {
      user = await this.prisma.user.create({
        data: {
          email: input.email,
          displayName: input.displayName,
          passwordHash,
          role: userCount === 0 ? 'ADMIN' : 'USER',
          projects: {
            create: {
              name: '默认项目',
              productionContext: projectProductionContextSchema.parse({}) as Prisma.InputJsonValue,
              canvases: {
                create: {
                  name: '默认场景',
                  sortOrder: 0,
                  graph: emptyGraph,
                  productionContext: sceneProductionContextSchema.parse({}) as Prisma.InputJsonValue,
                },
              },
            },
          },
          assetFolders: { create: [
            { kind: 'IMAGE', name: '图片' },
            { kind: 'AUDIO', name: '音频' },
            { kind: 'VIDEO', name: '视频' },
          ] },
        },
        select: { id: true, email: true, displayName: true, role: true, createdAt: true },
      });
    } catch (error) {
      if (this.isUniqueConstraint(error)) throw new DomainError('EMAIL_ALREADY_REGISTERED', '该邮箱已注册', HttpStatus.CONFLICT);
      throw error;
    }
    return this.issueTokens(user);
  }

  async login(input: LoginInput): Promise<AuthTokens> {
    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    if (!user || !(await argon2.verify(user.passwordHash, input.password))) {
      throw new DomainError('INVALID_CREDENTIALS', '邮箱或密码错误', HttpStatus.UNAUTHORIZED);
    }
    return this.issueTokens(user);
  }

  async refresh(refreshToken: string | undefined): Promise<AuthTokens> {
    if (!refreshToken) throw new DomainError('REFRESH_TOKEN_REQUIRED', '登录状态已失效', HttpStatus.UNAUTHORIZED);
    const payload = await this.verifyRefreshToken(refreshToken);
    const session = await this.prisma.refreshSession.findUnique({ where: { id: payload.sid }, include: { user: true } });
    if (!session || session.userId !== payload.sub || session.revokedAt || session.expiresAt <= new Date() || !this.hashMatches(refreshToken, session.tokenHash)) {
      throw new DomainError('INVALID_REFRESH_TOKEN', '登录状态已失效', HttpStatus.UNAUTHORIZED);
    }
    await this.prisma.refreshSession.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(session.user);
  }

  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken) return;
    try {
      const payload = await this.verifyRefreshToken(refreshToken);
      await this.prisma.refreshSession.updateMany({ where: { id: payload.sid, userId: payload.sub, revokedAt: null }, data: { revokedAt: new Date() } });
    } catch {
      // Logout is intentionally idempotent, including for expired cookies.
    }
  }

  async currentUser(userId: string): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new DomainError('USER_NOT_FOUND', '用户不存在', HttpStatus.NOT_FOUND);
    return this.toPublicUser(user);
  }

  private async issueTokens(user: Pick<User, 'id' | 'email' | 'displayName' | 'role' | 'createdAt'>): Promise<AuthTokens> {
    const sessionId = nanoid(24);
    const accessToken = await this.jwt.signAsync(
      { sub: user.id, email: user.email, role: user.role, type: 'access' },
      { secret: this.config.getOrThrow('JWT_ACCESS_SECRET'), expiresIn: this.config.getOrThrow('JWT_ACCESS_TTL') as never },
    );
    const refreshTtl = this.config.getOrThrow('JWT_REFRESH_TTL');
    const refreshToken = await this.jwt.signAsync(
      { sub: user.id, sid: sessionId, type: 'refresh' } satisfies RefreshPayload,
      { secret: this.config.getOrThrow('JWT_REFRESH_SECRET'), expiresIn: refreshTtl as never },
    );
    const ttlMilliseconds = ms(refreshTtl as ms.StringValue);
    if (typeof ttlMilliseconds !== 'number') throw new Error('JWT_REFRESH_TTL is invalid');
    await this.prisma.refreshSession.create({
      data: { id: sessionId, userId: user.id, tokenHash: this.hash(refreshToken), expiresAt: new Date(Date.now() + ttlMilliseconds) },
    });
    return { accessToken, refreshToken, user: this.toPublicUser(user) };
  }

  private async verifyRefreshToken(token: string): Promise<RefreshPayload> {
    try {
      const payload = await this.jwt.verifyAsync<RefreshPayload>(token, { secret: this.config.getOrThrow('JWT_REFRESH_SECRET') });
      if (payload.type !== 'refresh' || !payload.sub || !payload.sid) throw new Error('Invalid token type');
      return payload;
    } catch {
      throw new DomainError('INVALID_REFRESH_TOKEN', '登录状态已失效', HttpStatus.UNAUTHORIZED);
    }
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private hashMatches(value: string, expected: string): boolean {
    const actualBuffer = Buffer.from(this.hash(value), 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
  }

  private toPublicUser(user: Pick<User, 'id' | 'email' | 'displayName' | 'role' | 'createdAt'>): PublicUser {
    return { id: user.id, email: user.email, displayName: user.displayName, role: user.role, createdAt: user.createdAt.toISOString() };
  }

  private isUniqueConstraint(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002';
  }
}
