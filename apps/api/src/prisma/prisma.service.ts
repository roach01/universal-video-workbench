import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';
import type { Environment } from '../config/environment.js';

export const toMariaDbAdapterUrl = (databaseUrl: string): string =>
  databaseUrl.startsWith('mysql://') ? `mariadb://${databaseUrl.slice('mysql://'.length)}` : databaseUrl;

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService<Environment, true>) {
    super({ adapter: new PrismaMariaDb(toMariaDbAdapterUrl(config.getOrThrow('DATABASE_URL'))) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
