import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { CodexRuntimeManager } from '../codex/codex-runtime.manager.js';
import { CodexAgentRuntime } from '../codex/codex-agent-runtime.js';
import { CodexProviderController } from './codex-provider.controller.js';
import { CodexProviderService } from './codex-provider.service.js';

@Module({
  imports: [AuthModule],
  controllers: [CodexProviderController],
  providers: [CodexRuntimeManager, CodexAgentRuntime, CodexProviderService],
  exports: [CodexRuntimeManager, CodexAgentRuntime, CodexProviderService],
})
export class AgentProvidersModule {}
