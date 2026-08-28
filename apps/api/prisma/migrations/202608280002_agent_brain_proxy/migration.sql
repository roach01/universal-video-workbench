ALTER TABLE `AgentProviderSetting` ADD COLUMN `proxyUrl` VARCHAR(1000) NULL;
ALTER TABLE `AgentSession`
    ADD COLUMN `brainType` VARCHAR(16) NOT NULL DEFAULT 'codex',
    ADD COLUMN `textProviderConfigId` VARCHAR(30) NULL;
