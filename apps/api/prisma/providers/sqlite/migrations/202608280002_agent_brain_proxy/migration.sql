ALTER TABLE "AgentProviderSetting" ADD COLUMN "proxyUrl" TEXT;
ALTER TABLE "AgentSession" ADD COLUMN "brainType" TEXT NOT NULL DEFAULT 'codex';
ALTER TABLE "AgentSession" ADD COLUMN "textProviderConfigId" TEXT;
