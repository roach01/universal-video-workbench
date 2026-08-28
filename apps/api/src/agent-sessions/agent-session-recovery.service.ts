import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AgentSessionStore } from './agent-session.store.js';

@Injectable()
export class AgentSessionRecoveryService implements OnApplicationBootstrap {
  constructor(private readonly store: AgentSessionStore, private readonly prisma: PrismaService) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!this.prisma.isReady()) return;
    await this.store.recoverInterruptedSessions();
  }
}
